import { SEVERITIES } from '#src/config/council-config.dto.js';
import { roleLabels } from '#src/github/comment-body.js';

import { claimLimit, ignoredFileLimit, isStillOpen, type ReviewScope } from './transitions.js';
import type { ClaimStatus, RoleType } from '#generated/prisma/enums.js';
import type { Case, Claim } from '#generated/prisma/client.js';
import type { ReviewEvent } from '#src/github/github.service.js';

interface Reply {
  code: string;
  status: ClaimStatus;
  text: string;
  proposedSeverity?: string | null;
  citation?: { file: string; startLine: number; endLine: number; quote: string };
}

// The fence, or span delimiter, must be longer than every backtick run inside.
const backticksAround = (text: string, minimum: number): string => {
  const lengths = Array.from(text.matchAll(/`+/g), ([run]) => run.length + 1);

  return '`'.repeat(Math.max(minimum, ...lengths));
};

const codeSpan = (name: string): string => {
  const line = name.replace(/[\r\n]+/g, ' ');
  const ticks = backticksAround(line, 1);
  // Markdown strips the space; without it a backtick at an end would join the delimiter.
  const space = line.startsWith('`') || line.endsWith('`') ? ' ' : '';

  return `${ticks}${space}${line}${space}${ticks}`;
};

const citationBlocks = ({ file, startLine, endLine, quote }: NonNullable<Reply['citation']>) => {
  const lines = startLine === endLine ? `line ${startLine}` : `lines ${startLine}-${endLine}`;

  const fence = backticksAround(quote, 3);

  return [`${codeSpan(file)}, ${lines}`, `${fence}\n${quote}\n${fence}`];
};

export function replyText(role: RoleType, reply: Reply): string {
  const { code, status, text, proposedSeverity, citation } = reply;

  return [
    roleLabels[role],
    `**${code}: ${status}**`,
    text,
    ...(proposedSeverity ? [`Proposed severity: ${proposedSeverity}`] : []),
    ...(citation ? citationBlocks(citation) : []),
  ].join('\n\n');
}

type ReviewedCase = Pick<Case, 'id' | 'repo' | 'prNumber'>;

interface FinalReview {
  event: ReviewEvent;
  verdictSource: 'CONSENSUS' | 'JUDGE_RULING';
  claims: Pick<
    Claim,
    'code' | 'status' | 'severity' | 'proposedSeverity' | 'githubRootCommentId'
  >[];
  scope: ReviewScope;
  summary: string;
}

const headlines: Record<ReviewEvent, string> = {
  APPROVE: 'Approved by the Council',
  REQUEST_CHANGES: 'Changes requested by the Council',
  COMMENT: 'Reviewed by the Council without approval',
};

const openClaimsLine = ({ repo, prNumber }: ReviewedCase, claims: FinalReview['claims']) => {
  const open = claims.filter(({ status }) => isStillOpen(status));
  const names = open.map(({ code, severity, githubRootCommentId: commentId }) => {
    const name = `${code} ${severity}`;

    return commentId === null
      ? name
      : `[${name}](https://github.com/${repo}/pull/${prNumber}#discussion_r${commentId})`;
  });

  return open.length > 0 && `Still open: ${open.length} (${names.join(', ')})`;
};

const droppedClaimsLine = (claims: FinalReview['claims']) => {
  const dropped = claims.filter(({ status }) => status === 'DISMISSED' || status === 'OVERRULED');
  const downgraded = dropped.filter(({ proposedSeverity }) => proposedSeverity !== null).length;
  const note = downgraded > 0 ? `, of which downgraded: ${downgraded}` : '';

  return dropped.length > 0 && `Dropped: ${dropped.length}${note}`;
};

const unreviewedFilesLine = ({ ignored, too_large, partial, binary }: ReviewScope['coverage']) => {
  const counts = [
    [ignored, 'ignored'],
    [too_large, 'too large'],
    [partial, 'partly shown'],
    [binary, 'binary'],
  ] as const;
  const parts = counts.filter(([count]) => count > 0).map((part) => part.join(' '));

  return parts.length > 0 && `Not reviewed: ${parts.join(', ')}`;
};

const ignoredFilesLine = ({ coverage, ignoredFiles }: ReviewScope) => {
  const names = ignoredFiles.slice(0, ignoredFileLimit).map(codeSpan);
  const more = coverage.ignored - names.length;

  const rest = more > 0 ? ` and ${more} more` : '';

  return names.length > 0 && `Ignored files: ${names.join(', ')}${rest}`;
};

const overLimitLine = (severities: string[]) => {
  const parts = SEVERITIES.map((severity) => {
    const count = severities.filter((dropped) => dropped === severity).length;

    return count > 0 && `${count} ${severity}`;
  }).filter(Boolean);

  return (
    severities.length > 0 &&
    `Over the limit of ${claimLimit} claims, not debated: ${severities.length} (${parts.join(', ')})`
  );
};

export function finalReviewText(councilCase: ReviewedCase, review: FinalReview): string {
  const { event, verdictSource, claims, scope, summary } = review;
  const lines = [
    verdictSource === 'JUDGE_RULING' ? "Decided by the judge's ruling" : 'Decided by consensus',
    openClaimsLine(councilCase, claims),
    droppedClaimsLine(claims),
    scope.coverage.full + scope.coverage.partial === 0 && 'No file could be reviewed',
    unreviewedFilesLine(scope.coverage),
    ignoredFilesLine(scope),
    overLimitLine(scope.droppedSeverities),
  ];

  return [
    roleLabels.JUDGE,
    `**${headlines[event]} (Case ${councilCase.id})**`,
    lines
      .filter(Boolean)
      .map((line) => `- ${line}`)
      .join('\n'),
    'Summary by the judge:',
    summary,
  ].join('\n\n');
}

export function noticeText(caseId: number, reason: string): string {
  return `Case ${caseId} could not be reviewed: ${reason}`;
}
