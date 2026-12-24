import { Injectable, Logger } from '@nestjs/common';

import { RunnerService } from '#src/adapters/runner.service.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import { CouncilConfig, SEVERITIES } from '#src/config/council-config.dto.js';
import { canAnchor } from '#src/git/diff-lines.js';
import { GitService } from '#src/git/git.service.js';
import { GitHubService, type ReviewEvent } from '#src/github/github.service.js';

import { DocketService, type CompletedTurn, type LoadedCase } from './docket.service.js';
import {
  checkAnsweredCodes,
  checkClaimFiles,
  checkClaimLines,
  checkProposedSeverity,
} from './check-answer.js';
import { checkCitation } from './citation.js';
import { finalReviewText, noticeText, replyText } from './comments.js';
import { claimsPrompt, defensePrompt, evaluationPrompt, verdictPrompt } from './prompts.js';
import {
  askedClaims,
  claimLimit,
  decideVerdict,
  ignoredFileLimit,
  nextRole,
  type ReviewScope,
} from './transitions.js';

import type { CaseEvent, Claim } from '#generated/prisma/client.js';
import type { ClaimStatus, RoleType } from '#generated/prisma/enums.js';
import type { AttorneyResponseDto } from '#src/adapters/dto/attorney-response.dto.js';
import type { JudgeVerdictDto } from '#src/adapters/dto/judge-verdict.dto.js';
import type { ProsecutorEvaluationDto } from '#src/adapters/dto/prosecutor-evaluation.dto.js';

type Diff = Awaited<ReturnType<GitService['diff']>>;

interface Clone extends Diff {
  path: string;
}

const severityRank = (severity: string): number =>
  (SEVERITIES as readonly string[]).indexOf(severity);

// What the checked answer of a later turn holds, whichever role wrote it.
interface Answer {
  code: string;
  status: ClaimStatus;
  text: string;
  proposedSeverity?: string;
  citation?: { file: string; startLine: number; endLine: number; quote: string };
}

// The payloads were checked before they were saved.
const answersOf = ({ payload }: CaseEvent): Answer[] => {
  const { responses, evaluations, verdicts } = payload as unknown as Partial<
    AttorneyResponseDto & ProsecutorEvaluationDto & JudgeVerdictDto
  >;

  return [
    ...(responses ?? []).map((response) => ({ ...response, text: response.argument })),
    ...(evaluations ?? []).map((answer) => ({ ...answer, text: answer.reason })),
    ...(verdicts ?? []).map((ruling) => ({ ...ruling, text: ruling.rationale })),
  ];
};

const withAnswers = (claims: Claim[], answers: { code: string; status: ClaimStatus }[]) => {
  const statuses = new Map(answers.map(({ code, status }) => [code, status]));

  return claims.map(({ code, status, severity }) => ({
    status: statuses.get(code) ?? status,
    severity,
  }));
};

const scopeOf = (facts: Diff['facts'], droppedSeverities: string[]): ReviewScope => ({
  coverage: facts.coverage,
  ignoredFiles: facts.files
    .filter(({ inDiff }) => inDiff === 'ignored')
    .slice(0, ignoredFileLimit)
    .map(({ path }) => path),
  droppedSeverities,
});

// Turn 1 saves it, whichever role writes that turn.
const savedScope = ({ id, events }: LoadedCase): ReviewScope => {
  const { scope } = (events[0]?.payload ?? {}) as unknown as { scope?: ReviewScope };

  if (!scope) {
    throw new Error(`case ${id} has no review scope on turn 1`);
  }

  return scope;
};

const checkAsked = (claims: Claim[], role: RoleType, answers: { code: string }[]): void =>
  checkAnsweredCodes(
    askedClaims(claims, role).map(({ code }) => code),
    answers.map(({ code }) => code)
  );

const anchorOf = ({ filePath, startLine, endLine, subjectType }: Claim) =>
  subjectType === 'line' && startLine !== null && endLine !== null
    ? { type: 'line' as const, path: filePath, startLine, endLine }
    : { type: 'file' as const, path: filePath };

@Injectable()
export class OrchestratorService {
  private readonly logger = new Logger(OrchestratorService.name);

  constructor(
    private readonly docket: DocketService,
    private readonly runner: RunnerService,
    private readonly git: GitService,
    private readonly github: GitHubService,
    private readonly config: CouncilConfig
  ) {}

  async run(caseId: number): Promise<void> {
    try {
      await this.proceed(caseId);
    } catch (error) {
      // A case that is over ends quietly: rejecting would overwrite the winner's status.
      if (error instanceof UnreviewableError && !(await this.postNotice(caseId, error))) {
        return;
      }

      throw error;
    }
  }

  private async proceed(caseId: number): Promise<void> {
    let path: string | undefined;
    let clone: Clone | undefined;

    try {
      for (;;) {
        const loaded = await this.docket.load(caseId);

        if (!loaded) {
          this.logger.warn(`case ${caseId} is unknown`);
          return;
        }

        if (!(await this.renew(loaded, loaded.nextRole))) {
          return;
        }

        if (!(await this.publishLatest(loaded))) {
          return;
        }

        const latest = loaded.events.at(-1);

        if (latest?.role === 'JUDGE') {
          await this.finalise(loaded, latest);
          return;
        }

        if (!clone) {
          path = await this.checkout(loaded);
          clone = { path, ...(await this.git.diff(path, loaded.baseSha, loaded.headSha)) };
        }

        if (!(await this.takeTurn(loaded, clone))) {
          return;
        }
      }
    } finally {
      if (path) {
        await this.git.remove(path);
      }
    }
  }

  /** `false` means the case is over, so no notice was posted. */
  private async postNotice(caseId: number, error: UnreviewableError): Promise<boolean> {
    // Logged first: posting can fail, and its error would take this one's place.
    this.logger.error(`case ${caseId} could not be reviewed: ${error.message}`, error.stack);
    const loaded = await this.docket.load(caseId);

    // The reloaded `nextRole` is the last one renewed, so the status stays as it is.
    if (!loaded || !(await this.renew(loaded, loaded.nextRole))) {
      return false;
    }

    const body = noticeText(caseId, error.message);
    await this.github.submitReview(loaded, 'COMMENT', body, 'unreviewable');

    return true;
  }

  private async renew({ id }: LoadedCase, role: RoleType): Promise<boolean> {
    const isRunning = await this.docket.renewLock(id, role);

    if (!isRunning) {
      this.logger.log(`case ${id} is over; stopping`);
    }

    return isRunning;
  }

  private async save(caseId: number, turn: CompletedTurn): Promise<boolean> {
    const isSaved = await this.docket.saveTurn(caseId, turn);

    if (!isSaved) {
      this.logger.log(`case ${caseId}: turn ${turn.turn} was lost or the case is over; stopping`);
    }

    return isSaved;
  }

  /** `false` ends the run: the case or the turn is no longer ours. */
  private async takeTurn(loaded: LoadedCase, clone: Clone): Promise<boolean> {
    // Before turn 1 the saved `nextRole` may come from a failed run that saw another diff.
    const opener = clone.text === '' ? 'JUDGE' : 'PROSECUTOR';
    const role = loaded.currentTurn === 0 ? opener : loaded.nextRole;

    // The checkout can take minutes, so the lock is renewed again before the CLI starts.
    if (!(await this.renew(loaded, role))) {
      return false;
    }

    const turn = loaded.currentTurn + 1;
    const next = (claims: { status: ClaimStatus }[]) =>
      nextRole(claims, turn, this.config.max_turns);

    if (role === 'JUDGE') {
      return this.judgeTurn(loaded, clone, turn);
    }

    if (turn === 1) {
      return this.claimsTurn(loaded, clone, next);
    }

    if (role === 'ATTORNEY') {
      const prompt = defensePrompt(
        loaded,
        loaded.claims,
        loaded.events,
        this.config.block_on_severities
      );
      const payload = await this.runner.run('defense', prompt, clone.path);
      await this.checkDefense(loaded.claims, payload, clone.path);
      const nextRoleAfter = next(withAnswers(loaded.claims, payload.responses));

      return this.save(loaded.id, { turn, role, nextRole: nextRoleAfter, payload });
    }

    const prompt = evaluationPrompt(loaded, loaded.claims, clone.text);
    const payload = await this.runner.run('evaluation', prompt, clone.path);
    checkAsked(loaded.claims, role, payload.evaluations);
    const nextRoleAfter = next(withAnswers(loaded.claims, payload.evaluations));

    return this.save(loaded.id, { turn, role, nextRole: nextRoleAfter, payload });
  }

  private async judgeTurn(loaded: LoadedCase, clone: Clone, turn: number): Promise<boolean> {
    const scope = turn === 1 ? scopeOf(clone.facts, []) : savedScope(loaded);
    const prompt = verdictPrompt(loaded, loaded.claims, loaded.events, scope.coverage, clone.text);
    const answer = await this.runner.run('verdict', prompt, clone.path);
    checkAsked(loaded.claims, 'JUDGE', answer.verdicts);
    const claims = withAnswers(loaded.claims, answer.verdicts);
    const event = decideVerdict(claims, scope, this.config.block_on_severities);

    return this.save(loaded.id, {
      turn,
      role: 'JUDGE',
      nextRole: 'JUDGE',
      payload: { ...answer, event, ...(turn === 1 && { scope }) },
    });
  }

  private async finalise(loaded: LoadedCase, { payload }: CaseEvent): Promise<void> {
    // Checked and decided in the judge's turn; nothing here is computed again.
    const { event, summary } = payload as unknown as JudgeVerdictDto & { event: ReviewEvent };

    // The last verdict reply can take a while, and a new commit may have arrived meanwhile.
    if (!(await this.renew(loaded, 'JUDGE'))) {
      return;
    }

    const body = finalReviewText(loaded, {
      event,
      verdictSource: loaded.verdictSource as 'CONSENSUS' | 'JUDGE_RULING',
      claims: loaded.claims,
      scope: savedScope(loaded),
      summary,
    });
    const reviewId = await this.github.submitReview(loaded, event, body);

    if (!(await this.docket.closeCase(loaded.id, event, reviewId))) {
      this.logger.log(`case ${loaded.id} was over before its review was saved`);
    }
  }

  private async checkDefense(
    claims: Claim[],
    { responses }: AttorneyResponseDto,
    clonePath: string
  ): Promise<void> {
    checkAsked(claims, 'ATTORNEY', responses);

    for (const { code, citation, proposedSeverity } of responses) {
      const severity = claims.find((claim) => claim.code === code)?.severity ?? '';

      if (proposedSeverity) {
        checkProposedSeverity(severity, proposedSeverity, this.config.block_on_severities);
      }

      if (citation) {
        await checkCitation(clonePath, citation);
      }
    }
  }

  /** `false` means the case stopped on the way, and nothing more may be posted. */
  private async publishLatest(loaded: LoadedCase): Promise<boolean> {
    const event = loaded.events.at(-1);

    if (!event) {
      return true;
    }

    if (event.turn === 1) {
      return this.openThreads(loaded);
    }

    for (const answer of answersOf(event)) {
      const claim = loaded.claims.find(({ code }) => code === answer.code);

      if (!claim) {
        continue;
      }

      if (!(await this.renew(loaded, loaded.nextRole))) {
        return false;
      }

      await this.publishAnswer(loaded, claim, event, answer);
    }

    return true;
  }

  private async openThreads(loaded: LoadedCase): Promise<boolean> {
    for (const claim of loaded.claims.filter(({ githubThreadId }) => githubThreadId === null)) {
      if (!(await this.renew(loaded, loaded.nextRole))) {
        return false;
      }

      const thread = await this.github.openThread(loaded, claim, anchorOf(claim));
      await this.docket.saveThread(claim.id, thread);
    }

    return true;
  }

  private async publishAnswer(
    loaded: LoadedCase,
    claim: Claim,
    { role, turn }: CaseEvent,
    answer: Answer
  ): Promise<void> {
    await this.github.reply(loaded, claim, turn, replyText(role, answer));

    const isDropped = claim.status === 'DISMISSED' || claim.status === 'OVERRULED';

    if (!isDropped || claim.isThreadResolved || !claim.githubThreadId) {
      return;
    }

    if (await this.github.resolveThread(claim.githubThreadId)) {
      await this.docket.markThreadResolved(claim.id);
    }
  }

  private async checkout({ id, repo, prNumber, baseSha, headSha }: LoadedCase): Promise<string> {
    const token = await this.github.getToken();

    return this.git.checkout({ caseId: id, repo, prNumber, baseSha, headSha, token });
  }

  private async claimsTurn(
    loaded: LoadedCase,
    clone: Clone,
    next: (claims: { status: ClaimStatus }[]) => RoleType
  ): Promise<boolean> {
    const { facts, text } = clone;
    const answer = await this.runner.run('claims', claimsPrompt(loaded, facts, text), clone.path);
    checkClaimFiles(answer.claims, text);
    checkClaimLines(answer.claims);
    const sorted = answer.claims.toSorted(
      (first, second) => severityRank(first.severity) - severityRank(second.severity)
    );
    const newClaims = sorted.slice(0, claimLimit).map((claim, index) => {
      const startLine = claim.startLine ?? null;
      const endLine = claim.endLine ?? startLine;

      return {
        code: `C${index + 1}`,
        filePath: claim.file,
        startLine,
        endLine,
        subjectType:
          startLine !== null && canAnchor(clone.files, claim.file, startLine, endLine ?? startLine)
            ? 'line'
            : 'file',
        severity: claim.severity,
        title: claim.title,
        objection: claim.objection,
      };
    });
    const scope = scopeOf(
      facts,
      sorted.slice(claimLimit).map(({ severity }) => severity)
    );
    const openClaims = newClaims.map(() => ({ status: 'OPEN' as const }));

    return this.save(loaded.id, {
      turn: 1,
      role: 'PROSECUTOR',
      nextRole: next(openClaims),
      payload: { ...answer, scope },
      newClaims,
    });
  }
}
