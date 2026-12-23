import { RetryableError } from '#src/common/retryable-error.js';

import {
  checkAnsweredCodes,
  checkClaimFiles,
  checkClaimLines,
  checkProposedSeverity,
} from './check-answer.js';

describe('checkAnsweredCodes', () => {
  it.each([
    ['a missing', ['C1']],
    ['an extra', ['C1', 'C2', 'C3']],
    ['a repeated', ['C1', 'C2', 'C2']],
    ['a repeated code in place of a missing', ['C1', 'C1']],
  ])('throws for %s code', (_problem, answered) => {
    expect(() => checkAnsweredCodes(['C1', 'C2'], answered)).toThrow(RetryableError);
  });

  it('passes the same codes in another order', () => {
    expect(() => checkAnsweredCodes(['C1', 'C2'], ['C2', 'C1'])).not.toThrow();
  });
});

const diffText = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1 +1 @@',
  '-old',
  "+import './package-lock.json';",
  '',
].join('\n');

describe('checkClaimFiles', () => {
  it('passes a claim on a file in the diff text', () => {
    expect(() => checkClaimFiles([{ file: 'src/a.ts' }], diffText)).not.toThrow();
  });

  // The facts list ignored files such as a lockfile, but the diff text has no section for them.
  it.each(['src/b.ts', 'package-lock.json'])('throws for a claim on %s', (file) => {
    expect(() => checkClaimFiles([{ file: 'src/a.ts' }, { file }], diffText)).toThrow(
      RetryableError
    );
  });
});

describe('checkClaimLines', () => {
  it.each([
    ['endLine without startLine', { endLine: 3 }],
    ['endLine before startLine', { startLine: 4, endLine: 3 }],
  ])('throws for %s', (_problem, lines) => {
    expect(() => checkClaimLines([{}, lines])).toThrow(RetryableError);
  });

  it.each([
    ['only startLine', { startLine: 3 }],
    ['equal lines', { startLine: 3, endLine: 3 }],
    ['no lines', {}],
  ])('passes %s', (_case, lines) => {
    expect(() => checkClaimLines([lines])).not.toThrow();
  });
});

describe('checkProposedSeverity', () => {
  it.each([
    ['equal to the claim', 'WARNING', 'WARNING', ['BLOCKER']],
    ['higher than the claim', 'WARNING', 'BLOCKER', []],
    ['blocking', 'BLOCKER', 'WARNING', ['BLOCKER', 'WARNING']],
    ['BLOCKER for a NIT', 'NIT', 'BLOCKER', []],
    ['WARNING for a NIT', 'NIT', 'WARNING', []],
    ['NIT for a NIT', 'NIT', 'NIT', []],
  ])('throws for a proposal %s', (_problem, severity, proposed, blocking) => {
    expect(() => checkProposedSeverity(severity, proposed, blocking)).toThrow(RetryableError);
  });

  it('passes a lower proposal that does not block', () => {
    expect(() => checkProposedSeverity('BLOCKER', 'WARNING', ['BLOCKER'])).not.toThrow();
  });
});
