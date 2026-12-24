import { allowedDowngrades, askedClaims, claimLimit } from './transitions.js';
import { cleanText, createDelimiters } from './untrusted-text.js';

import type { Case, CaseEvent, Claim } from '#generated/prisma/client.js';
import type { PreflightFacts } from '#src/git/preflight-facts.js';

type PullRequestText = Pick<Case, 'prTitle' | 'prBody'>;

type DebatedClaim = Pick<
  Claim,
  | 'code'
  | 'status'
  | 'filePath'
  | 'startLine'
  | 'endLine'
  | 'severity'
  | 'title'
  | 'objection'
  | 'defenseText'
  | 'defenseCitation'
  | 'proposedSeverity'
>;

type Turn = Pick<CaseEvent, 'turn' | 'payload'>;

interface Evaluations {
  evaluations?: { code: string; reason: string }[];
}

// The payloads were validated before they were saved.
function lastReasons(events: Turn[]): Map<string, string> {
  const latest = events
    .toSorted((first, second) => second.turn - first.turn)
    .map(({ payload }) => (payload as Evaluations).evaluations)
    .find((evaluations) => evaluations !== undefined);

  return new Map(latest?.map(({ code, reason }) => [code, reason]));
}

// JSON keeps a role's text, and the file names in it, from posing as another claim or field.
function claimsJson(claims: DebatedClaim[], reasons = new Map<string, string>()): string {
  return JSON.stringify(
    claims.map((claim) => ({
      code: claim.code,
      status: claim.status,
      file: claim.filePath,
      startLine: claim.startLine,
      endLine: claim.endLine,
      severity: claim.severity,
      title: claim.title,
      objection: claim.objection,
      defense: claim.defenseText,
      citation: claim.defenseCitation,
      proposedSeverity: claim.proposedSeverity,
      lastReason: reasons.get(claim.code),
    }))
  );
}

const listCodes = (claims: DebatedClaim[]) => claims.map(({ code }) => code).join(', ') || 'none';

// The labels must be literals from this file: wrap does not escape them.
function assemble(
  instructions: string[],
  pullRequest: PullRequestText,
  blocks: Record<string, string>
): string {
  const delimiters = createDelimiters();
  const quoted = {
    title: cleanText(pullRequest.prTitle, 300),
    description: cleanText(pullRequest.prBody, 10_000),
    ...blocks,
  };

  return [
    delimiters.notice,
    ...instructions,
    ...Object.entries(quoted).map(([label, text]) => delimiters.wrap(label, text)),
  ].join('\n\n');
}

export function claimsPrompt(
  pullRequest: PullRequestText,
  facts: PreflightFacts,
  diff: string
): string {
  return assemble(
    [
      `Raise your claims against this pull request: at most ${claimLimit} claims, the most severe ones.`,
    ],
    pullRequest,
    { facts: JSON.stringify(facts), diff }
  );
}

export function evaluationPrompt(
  pullRequest: PullRequestText,
  claims: DebatedClaim[],
  diff: string
): string {
  const asked = askedClaims(claims, 'PROSECUTOR');

  return assemble(
    [`Evaluate the Attorney's answers. Answer these claims: ${listCodes(asked)}`],
    pullRequest,
    { claims: claimsJson(asked), diff }
  );
}

export function defensePrompt(
  pullRequest: PullRequestText,
  claims: DebatedClaim[],
  events: Turn[],
  blockOnSeverities: string[]
): string {
  const asked = askedClaims(claims, 'ATTORNEY');
  const allowed = asked.map(({ code, severity }) => {
    const lower = allowedDowngrades(severity, blockOnSeverities).join(', ') || 'none';

    return `${code}: ${lower}`;
  });

  return assemble(
    [
      'Answer these claims. After each code are the severities you may propose with MITIGATED.',
      allowed.join('\n'),
    ],
    pullRequest,
    { claims: claimsJson(asked, lastReasons(events)) }
  );
}

export function verdictPrompt(
  pullRequest: PullRequestText,
  claims: DebatedClaim[],
  events: Turn[],
  coverage: PreflightFacts['coverage'],
  diff: string
): string {
  const deadlocked = askedClaims(claims, 'JUDGE');
  // A dropped claim is left out: the judge never sees it.
  const agreed = claims.filter(({ status }) => status === 'CONCEDED');
  const { full, partial, too_large: tooLarge, binary, ignored } = coverage;

  return assemble(
    [
      `Rule on these claims: ${listCodes(deadlocked)}`,
      `Do not rule on these agreed claims: ${listCodes(agreed)}`,
      `Changed files by how much of them is in the diff: full ${full}, partial ${partial}, too large ${tooLarge}, binary ${binary}, ignored ${ignored}`,
    ],
    pullRequest,
    {
      'deadlocked-claims': claimsJson(deadlocked, lastReasons(events)),
      'agreed-claims': claimsJson(agreed),
      diff,
    }
  );
}
