import { RetryableError } from '#src/common/retryable-error.js';
import { parseDiff } from '#src/git/diff-lines.js';

import { allowedDowngrades } from './transitions.js';

export function checkAnsweredCodes(askedCodes: string[], answeredCodes: string[]): void {
  const asked = JSON.stringify(askedCodes.toSorted());
  const answered = JSON.stringify(answeredCodes.toSorted());

  if (asked !== answered) {
    throw new RetryableError(`asked about the codes ${asked}, answered ${answered}`);
  }
}

export function checkClaimFiles(claims: { file: string }[], diffText: string): void {
  const files = parseDiff(diffText);
  const unknown = claims.find(({ file }) => !files.has(file));

  if (unknown) {
    throw new RetryableError(
      `a claim is on ${JSON.stringify(unknown.file)}, which is not in the diff`
    );
  }
}

export function checkClaimLines(claims: { startLine?: number; endLine?: number }[]): void {
  for (const { startLine, endLine } of claims) {
    if (endLine !== undefined && (startLine === undefined || endLine < startLine)) {
      throw new RetryableError(`a claim has no line range from ${startLine} to ${endLine}`);
    }
  }
}

export function checkProposedSeverity(
  severity: string,
  proposedSeverity: string,
  blockOnSeverities: string[]
): void {
  if (!allowedDowngrades(severity, blockOnSeverities).includes(proposedSeverity)) {
    throw new RetryableError(
      `a ${severity} claim can't be lowered to ${JSON.stringify(proposedSeverity)}`
    );
  }
}
