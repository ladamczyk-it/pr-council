import { Injectable } from '@nestjs/common';

import { PrismaService } from '#src/prisma/prisma.service.js';

import type { Case, CaseEvent, Claim, Prisma } from '#generated/prisma/client.js';
import type { CaseStatus, RoleType } from '#generated/prisma/enums.js';
import type { AttorneyResponseDto } from '#src/adapters/dto/attorney-response.dto.js';
import type { JudgeVerdictDto } from '#src/adapters/dto/judge-verdict.dto.js';
import type { ProsecutorClaimsDto } from '#src/adapters/dto/prosecutor-claims.dto.js';
import type { ProsecutorEvaluationDto } from '#src/adapters/dto/prosecutor-evaluation.dto.js';
import type { ReviewEvent } from '#src/github/github.service.js';

import type { ReviewScope } from './transitions.js';

type NewClaim = Pick<
  Claim,
  'code' | 'filePath' | 'startLine' | 'endLine' | 'subjectType' | 'severity' | 'title' | 'objection'
>;

export type LoadedCase = Case & { claims: Claim[]; events: CaseEvent[] };

export type CompletedTurn = {
  turn: number; // the number of the turn being saved, from 1
  nextRole: RoleType;
  newClaims?: readonly NewClaim[]; // turn 1
} & (
  | {
      role: 'PROSECUTOR';
      payload: (ProsecutorClaimsDto | ProsecutorEvaluationDto) & { scope?: ReviewScope };
    }
  | { role: 'ATTORNEY'; payload: AttorneyResponseDto }
  | { role: 'JUDGE'; payload: JudgeVerdictDto & { event: ReviewEvent; scope?: ReviewScope } }
);

type CaseFailure =
  | { status: 'RETRY_WAIT'; retryCount: number; nextRetryAt: Date; lastError: string }
  | { status: 'FAILED_PERMANENT'; lastError: string };

type PullRequestEvent = Pick<
  Case,
  'repo' | 'prNumber' | 'baseRef' | 'headRef' | 'baseSha' | 'headSha' | 'prTitle' | 'prBody'
> & { prUpdatedAt: Date };

// The statuses of a case that a run has taken and is working on.
const takenStatuses: CaseStatus[] = ['IN_PROGRESS', 'AWAITING_JUDGE'];

const runningStatuses: CaseStatus[] = [...takenStatuses, 'QUEUED', 'RETRY_WAIT'];

// A case in any other status is over, and only `openCase` may change it, to set `prUpdatedAt`,
// and `retryCase`, to queue a failed one again.
const runningCase = (id: number) => ({ id, status: { in: runningStatuses } });

const retryableStatuses: CaseStatus[] = ['RETRY_WAIT', 'FAILED_PERMANENT'];

const statusBefore = (role: RoleType): CaseStatus =>
  role === 'JUDGE' ? 'AWAITING_JUDGE' : 'IN_PROGRESS';

const staleAfterMilliseconds = 10 * 60 * 1000;
const silentStop = 'the run stopped without recording an error';

type TakeChanges = {
  status: CaseStatus;
  lockedAt?: Date;
  retryCount?: number;
  lastError?: string;
};

// What taking the case writes, or `null` when it may not be taken.
const changesOnTake = (found: Case, retryLimit: number): TakeChanges | null => {
  const { status, nextRole, lockedAt, retryCount, nextRetryAt } = found;
  const now = new Date();
  const taken = { status: statusBefore(nextRole), lockedAt: now };

  if (status === 'QUEUED') {
    return taken;
  }

  if (status === 'RETRY_WAIT') {
    return nextRetryAt && nextRetryAt <= now ? taken : null;
  }

  const isRunning = takenStatuses.includes(status);
  const isStale = lockedAt !== null && lockedAt.getTime() < now.getTime() - staleAfterMilliseconds;

  if (!isRunning || !isStale) {
    return null;
  }

  return retryCount < retryLimit
    ? { ...taken, retryCount: retryCount + 1, lastError: silentStop }
    : { status: 'FAILED_PERMANENT', lastError: silentStop };
};

const resolvedStatuses: Record<ReviewEvent, CaseStatus> = {
  APPROVE: 'RESOLVED_APPROVED',
  REQUEST_CHANGES: 'RESOLVED_CHANGES_REQUESTED',
  COMMENT: 'RESOLVED_COMMENTED',
};

// A commit whose case failed for good or was superseded may be reviewed again.
const matchableStatuses: CaseStatus[] = [...runningStatuses, ...Object.values(resolvedStatuses)];

const claimChanges = ({ role, payload }: CompletedTurn) => {
  if (role === 'ATTORNEY') {
    return payload.responses.map(({ code, status, argument, citation, proposedSeverity }) => ({
      code,
      data: {
        status,
        defenseText: argument,
        // `null` clears the earlier answer's value; Prisma leaves an `undefined` field as it is.
        defenseCitation: citation ? JSON.stringify(citation) : null,
        proposedSeverity: proposedSeverity ?? null,
      },
    }));
  }

  if (role === 'JUDGE') {
    return payload.verdicts.map(({ code, status, rationale }) => ({
      code,
      data: { status, judgeRationale: rationale },
    }));
  }

  // The claims of turn 1 are created, not changed.
  const evaluations = 'evaluations' in payload ? payload.evaluations : [];

  return evaluations.map(({ code, status }) => ({ code, data: { status } }));
};

const verdictSourceOf = ({ role, payload }: CompletedTurn) => {
  if (role !== 'JUDGE') {
    return undefined;
  }

  return payload.verdicts.length > 0 ? 'JUDGE_RULING' : 'CONSENSUS';
};

// A DTO instance keeps its unset fields as `undefined`, and a class is not a JSON value.
const toJson = (value: object): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

@Injectable()
export class DocketService {
  constructor(private readonly prisma: PrismaService) {}

  async openCase(pullRequest: PullRequestEvent): Promise<{ caseId: number } | { ignored: string }> {
    const { repo, prNumber, headSha, baseRef, prUpdatedAt } = pullRequest;

    // The adapter has one connection: a query outside `tx` would join this transaction.
    return this.prisma.$transaction(async (tx) => {
      const later = await tx.case.findFirst({
        where: { repo, prNumber, prUpdatedAt: { gt: prUpdatedAt } },
      });

      if (later) {
        return { ignored: 'a newer event of this pull request was already handled' };
      }

      const newest = await tx.case.findFirst({
        where: { repo, prNumber },
        orderBy: { id: 'desc' },
      });
      const isSameCommit = newest?.headSha === headSha && newest.baseRef === baseRef;
      const match = isSameCommit && matchableStatuses.includes(newest.status) ? newest : null;

      await tx.case.updateMany({
        where: { repo, prNumber, status: { in: runningStatuses }, id: { not: match?.id } },
        data: { status: 'SUPERSEDED' },
      });

      if (match) {
        // So that a late event from before this one cannot supersede the case.
        await tx.case.update({ where: { id: match.id }, data: { prUpdatedAt } });

        return { ignored: 'this commit already has a case' };
      }

      const { id } = await tx.case.create({ data: pullRequest });

      return { caseId: id };
    });
  }

  async retryCase(caseId: number): Promise<{ caseId: number } | { refused: string } | null> {
    // The adapter has one connection: a query outside `tx` would join this transaction.
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.case.findUnique({ where: { id: caseId } });

      if (!found) {
        return null;
      }

      if (!retryableStatuses.includes(found.status)) {
        return {
          refused: `case ${caseId} is ${found.status}; only RETRY_WAIT and FAILED_PERMANENT cases can be retried`,
        };
      }

      // A case that failed for good is not superseded, so its verdict could follow a newer one.
      const newest = await tx.case.findFirstOrThrow({
        where: { repo: found.repo, prNumber: found.prNumber },
        orderBy: { id: 'desc' },
      });

      if (newest.id > caseId) {
        return {
          refused: `case ${caseId} is not the newest of its pull request; case ${newest.id} is`,
        };
      }

      // `takeCase` runs outside a transaction, so its write can land between the read and this one.
      const { count } = await tx.case.updateMany({
        where: { id: caseId, status: { in: retryableStatuses } },
        data: {
          status: 'QUEUED',
          retryCount: 0,
          nextRetryAt: null,
          lastError: null,
          lockedAt: null,
        },
      });

      return count > 0
        ? { caseId }
        : { refused: `case ${caseId} changed while it was being retried` };
    });
  }

  load(caseId: number): Promise<LoadedCase | null> {
    return this.prisma.case.findUnique({
      where: { id: caseId },
      include: { claims: { orderBy: { id: 'asc' } }, events: { orderBy: { turn: 'asc' } } },
    });
  }

  listCases({
    repo,
    status,
    limit,
    before,
  }: {
    repo?: string;
    status?: CaseStatus;
    limit: number;
    before?: number;
  }): Promise<Omit<Case, 'prBody'>[]> {
    return this.prisma.case.findMany({
      where: { repo, status, id: { lt: before } },
      omit: { prBody: true },
      orderBy: { id: 'desc' },
      take: limit,
    });
  }

  async renewLock(caseId: number, nextRole: RoleType): Promise<boolean> {
    const { count } = await this.prisma.case.updateMany({
      where: runningCase(caseId),
      data: { nextRole, status: statusBefore(nextRole), lockedAt: new Date() },
    });

    return count > 0;
  }

  async dueCaseIds(): Promise<number[]> {
    const now = new Date();
    const staleBefore = new Date(now.getTime() - staleAfterMilliseconds);
    const due = await this.prisma.case.findMany({
      where: {
        OR: [
          { status: 'RETRY_WAIT', nextRetryAt: { lte: now } },
          { status: { in: takenStatuses }, lockedAt: { lt: staleBefore } },
          { status: 'QUEUED' },
        ],
      },
      select: { id: true },
      orderBy: { id: 'asc' },
    });

    return due.map(({ id }) => id);
  }

  async takeCase(
    caseId: number,
    retryLimit: number
  ): Promise<Pick<Case, 'status' | 'retryCount'> | null> {
    const found = await this.prisma.case.findUnique({ where: { id: caseId } });
    const changes = found && changesOnTake(found, retryLimit);

    if (!changes) {
      return null;
    }

    const { status, lockedAt, retryCount } = found;
    // The values just read must still hold, or another worker got here first.
    const { count } = await this.prisma.case.updateMany({
      where: { id: caseId, status, lockedAt, retryCount },
      data: changes,
    });

    return count > 0
      ? { status: changes.status, retryCount: changes.retryCount ?? retryCount }
      : null;
  }

  async saveFailure(
    caseId: number,
    takenRetryCount: number,
    failure: CaseFailure
  ): Promise<boolean> {
    const { count } = await this.prisma.case.updateMany({
      where: {
        id: caseId,
        retryCount: takenRetryCount,
        status: { in: takenStatuses },
      },
      data: { ...failure, lastError: failure.lastError.slice(0, 1000) },
    });

    return count > 0;
  }

  async closeCase(caseId: number, event: ReviewEvent, reviewId: bigint): Promise<boolean> {
    const { count } = await this.prisma.case.updateMany({
      where: runningCase(caseId),
      data: { status: resolvedStatuses[event], githubReviewId: reviewId, resolvedAt: new Date() },
    });

    return count > 0;
  }

  async saveThread(
    claimId: number,
    { rootCommentId, threadId }: { rootCommentId: bigint; threadId: string }
  ): Promise<void> {
    await this.prisma.claim.update({
      where: { id: claimId },
      data: { githubRootCommentId: rootCommentId, githubThreadId: threadId },
    });
  }

  async markThreadResolved(claimId: number): Promise<void> {
    await this.prisma.claim.update({ where: { id: claimId }, data: { isThreadResolved: true } });
  }

  async saveTurn(caseId: number, completed: CompletedTurn): Promise<boolean> {
    const { turn, role, nextRole, payload, newClaims = [] } = completed;

    // The adapter has one connection: a query outside `tx` would join this transaction.
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.case.updateMany({
        where: { ...runningCase(caseId), currentTurn: turn - 1 },
        data: {
          currentTurn: turn,
          nextRole,
          status: statusBefore(nextRole),
          lockedAt: new Date(),
          verdictSource: verdictSourceOf(completed),
        },
      });

      // Nothing is written yet, so there is nothing to roll back.
      if (count === 0) {
        return false;
      }

      await tx.claim.createMany({ data: newClaims.map((claim) => ({ ...claim, caseId })) });

      for (const { code, data } of claimChanges(completed)) {
        await tx.claim.update({ where: { caseId_code: { caseId, code } }, data });
      }

      await tx.caseEvent.create({ data: { caseId, turn, role, payload: toJson(payload) } });

      return true;
    });
  }
}
