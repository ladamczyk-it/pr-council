import { ClaimStatus, RoleType } from '#generated/prisma/enums.js';

import {
  allowedDowngrades,
  askedClaims,
  decideVerdict,
  isDropped,
  isStillOpen,
  nextRole,
} from './transitions.js';

const claimsIn = (...statuses: ClaimStatus[]) => statuses.map((status) => ({ status }));

describe('askedClaims', () => {
  it.each([
    [RoleType.ATTORNEY, ['OPEN', 'UPHELD']],
    [RoleType.PROSECUTOR, ['DEFENDED', 'MITIGATED']],
    [RoleType.JUDGE, ['UPHELD']],
  ])('gives %s the claims that are %j', (role, expected) => {
    const claims = claimsIn(
      'OPEN',
      'DEFENDED',
      'MITIGATED',
      'CONCEDED',
      'DISMISSED',
      'UPHELD',
      'SUSTAINED',
      'OVERRULED'
    );

    expect(askedClaims(claims, role)).toStrictEqual(claimsIn(...(expected as ClaimStatus[])));
  });
});

describe('nextRole', () => {
  it.each([
    [['DEFENDED'], 0],
    [['MITIGATED'], 0],
    [['OPEN', 'UPHELD', 'DEFENDED'], 1],
    [['OPEN', 'UPHELD', 'MITIGATED'], 1],
    [['DEFENDED'], 7],
    [['MITIGATED'], 7],
  ] as [ClaimStatus[], number][])(
    'gives the prosecutor for %j after %i turns of 2',
    (statuses, completedTurns) => {
      expect(nextRole(claimsIn(...statuses), completedTurns, 2)).toBe('PROSECUTOR');
    }
  );
});

describe('nextRole with an unanswered claim', () => {
  it.each([
    [['OPEN'], 0],
    [['OPEN'], 7],
    [['UPHELD', 'OPEN'], 7],
  ] as [ClaimStatus[], number][])(
    'gives the attorney for %j after %i turns of 2',
    (statuses, completedTurns) => {
      expect(nextRole(claimsIn(...statuses), completedTurns, 2)).toBe('ATTORNEY');
    }
  );
});

describe('nextRole with an upheld claim', () => {
  it.each([
    [3, 2, 'JUDGE'],
    [3, 3, 'JUDGE'],
    [3, 4, 'ATTORNEY'],
    [3, 5, 'ATTORNEY'],
    [5, 4, 'JUDGE'],
    [5, 5, 'JUDGE'],
  ])('after %i turns of %i gives %s', (completedTurns, maxTurns, role) => {
    expect(nextRole(claimsIn('UPHELD'), completedTurns, maxTurns)).toBe(role);
  });
});

describe('nextRole with nothing left to debate', () => {
  it.each([
    [[]],
    [['CONCEDED']],
    [['DISMISSED']],
    [['SUSTAINED']],
    [['OVERRULED']],
    [['CONCEDED', 'DISMISSED', 'SUSTAINED', 'OVERRULED']],
  ] as [ClaimStatus[]][])('gives the judge for %j', (statuses) => {
    expect(nextRole(claimsIn(...statuses), 1, 4)).toBe('JUDGE');
  });
});

describe('allowedDowngrades', () => {
  it.each([
    ['BLOCKER', ['BLOCKER'], ['WARNING', 'NIT']],
    ['BLOCKER', ['BLOCKER', 'WARNING'], ['NIT']],
    ['NIT', ['BLOCKER'], []],
  ])('lets %s with %j blocking drop to %j', (severity, blocking, expected) => {
    expect(allowedDowngrades(severity, blocking)).toStrictEqual(expected);
  });
});

describe('isStillOpen', () => {
  it.each([
    ['OPEN', false],
    ['DEFENDED', false],
    ['MITIGATED', false],
    ['CONCEDED', true],
    ['DISMISSED', false],
    ['UPHELD', false],
    ['SUSTAINED', true],
    ['OVERRULED', false],
  ] as const)('for %s is %s', (status, expected) => {
    expect(isStillOpen(status)).toBe(expected);
  });
});

describe('isDropped', () => {
  it.each([
    ['OPEN', false],
    ['DEFENDED', false],
    ['MITIGATED', false],
    ['CONCEDED', false],
    ['DISMISSED', true],
    ['UPHELD', false],
    ['SUSTAINED', false],
    ['OVERRULED', true],
  ] as const)('for %s is %s', (status, expected) => {
    expect(isDropped(status)).toBe(expected);
  });
});

const readInFull = { full: 1, partial: 0, ignored: 0, too_large: 0, binary: 0 };

const scopeWith = (coverage = readInFull, droppedSeverities: string[] = []) => ({
  coverage,
  ignoredFiles: [],
  droppedSeverities,
});

const claim = (status: ClaimStatus, severity: string, proposedSeverity?: string) => ({
  status,
  severity,
  proposedSeverity,
});

const unread = { full: 0, partial: 1, ignored: 0, too_large: 1, binary: 1 };

describe('decideVerdict with a blocking claim', () => {
  it.each([
    ['CONCEDED', undefined, readInFull],
    ['SUSTAINED', undefined, readInFull],
    ['CONCEDED', 'NIT', readInFull],
    ['SUSTAINED', 'NIT', readInFull],
    ['CONCEDED', undefined, unread],
    ['SUSTAINED', undefined, unread],
  ] as const)('requests changes for %s, proposed %s', (status, proposed, coverage) => {
    const claims = [claim(status, 'BLOCKER', proposed)];

    expect(decideVerdict(claims, scopeWith(coverage), ['BLOCKER'])).toBe('REQUEST_CHANGES');
  });
});

describe('decideVerdict approving', () => {
  it('approves a CONCEDED WARNING that does not block', () => {
    expect(decideVerdict([claim('CONCEDED', 'WARNING')], scopeWith(), ['BLOCKER'])).toBe('APPROVE');
  });
});

describe('decideVerdict with a rejected claim', () => {
  it.each(['DISMISSED', 'OVERRULED'] as const)('approves a %s blocker', (status) => {
    expect(decideVerdict([claim(status, 'BLOCKER')], scopeWith(), ['BLOCKER'])).toBe('APPROVE');
  });
});

describe('decideVerdict over the files read', () => {
  it.each([
    ['one partial', { ...readInFull, partial: 1 }, 'COMMENT'],
    ['one too_large', { ...readInFull, too_large: 1 }, 'COMMENT'],
    ['one binary', { ...readInFull, binary: 1 }, 'COMMENT'],
    ['ignored beside full', { ...readInFull, ignored: 1 }, 'APPROVE'],
    ['only ignored', { ...readInFull, full: 0, ignored: 1 }, 'COMMENT'],
    ['no', { ...readInFull, full: 0 }, 'COMMENT'],
  ])('with %s files gives the event', (_name, coverage, event) => {
    expect(decideVerdict([], scopeWith(coverage), ['BLOCKER'])).toBe(event);
  });
});

describe('decideVerdict with a dropped claim', () => {
  it.each([
    ['BLOCKER', 'COMMENT'],
    ['WARNING', 'APPROVE'],
  ])('with a dropped %s gives %s', (dropped, event) => {
    expect(decideVerdict([], scopeWith(readInFull, [dropped]), ['BLOCKER'])).toBe(event);
  });
});

describe('decideVerdict with an undecided claim', () => {
  it.each(['OPEN', 'UPHELD', 'DEFENDED', 'MITIGATED'] as const)('throws for %s', (status) => {
    const claims = [claim('CONCEDED', 'BLOCKER'), claim(status, 'NIT')];

    expect(() => decideVerdict(claims, scopeWith(), ['BLOCKER'])).toThrow(
      `a ${status} claim has no verdict yet`
    );
  });
});
