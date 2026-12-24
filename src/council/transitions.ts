import { SEVERITIES } from '#src/config/council-config.dto.js';

import type { ClaimStatus, RoleType } from '#generated/prisma/enums.js';
import type { PreflightFacts } from '#src/git/preflight-facts.js';
import type { ReviewEvent } from '#src/github/github.service.js';

export const claimLimit = 20;
export const ignoredFileLimit = 50;

export interface ReviewScope {
  coverage: PreflightFacts['coverage'];
  ignoredFiles: string[]; // from facts.files, at most 50
  droppedSeverities: string[]; // one per claim over the limit of 20
}

const askedStatuses: Record<RoleType, ClaimStatus[]> = {
  PROSECUTOR: ['DEFENDED', 'MITIGATED'],
  ATTORNEY: ['OPEN', 'UPHELD'],
  JUDGE: ['UPHELD'],
};

const finalStatuses: ClaimStatus[] = ['CONCEDED', 'DISMISSED', 'SUSTAINED', 'OVERRULED'];

export function askedClaims<T extends { status: ClaimStatus }>(claims: T[], role: RoleType): T[] {
  return claims.filter(({ status }) => askedStatuses[role].includes(status));
}

export function nextRole(
  claims: { status: ClaimStatus }[],
  completedTurns: number,
  maxTurns: number
): RoleType {
  if (askedClaims(claims, 'PROSECUTOR').length > 0) {
    return 'PROSECUTOR';
  }

  if (claims.some(({ status }) => status === 'OPEN')) {
    return 'ATTORNEY';
  }

  const isUpheld = claims.some(({ status }) => status === 'UPHELD');

  return isUpheld && completedTurns < maxTurns ? 'ATTORNEY' : 'JUDGE';
}

export function isStillOpen(status: ClaimStatus): boolean {
  return status === 'CONCEDED' || status === 'SUSTAINED';
}

export function isDropped(status: ClaimStatus): boolean {
  return status === 'DISMISSED' || status === 'OVERRULED';
}

export function allowedDowngrades(severity: string, blockOnSeverities: string[]): string[] {
  // SEVERITIES runs from the highest to the lowest.
  const lower = SEVERITIES.slice(SEVERITIES.findIndex((known) => known === severity) + 1);

  return lower.filter((candidate) => !blockOnSeverities.includes(candidate));
}

export function decideVerdict(
  claims: { status: ClaimStatus; severity: string }[],
  scope: ReviewScope,
  blockOnSeverities: string[]
): ReviewEvent {
  const undecided = claims.find(({ status }) => !finalStatuses.includes(status));

  if (undecided) {
    throw new Error(`a ${undecided.status} claim has no verdict yet`);
  }

  const blocks = (severity: string) => blockOnSeverities.includes(severity);

  const isBlocked = claims.some(({ status, severity }) => isStillOpen(status) && blocks(severity));

  if (isBlocked) {
    return 'REQUEST_CHANGES';
  }

  const { full, partial, too_large: tooLarge, binary } = scope.coverage;
  const isPartlyUnread = partial + tooLarge + binary > 0 || full + partial === 0;

  return isPartlyUnread || scope.droppedSeverities.some(blocks) ? 'COMMENT' : 'APPROVE';
}
