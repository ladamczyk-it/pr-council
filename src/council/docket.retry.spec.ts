import { jest } from '@jest/globals';

import { fakeCouncil, type FakeCouncil } from '../../test/helpers/fakeCouncil.js';

const repo = 'acme/retry-docket';
const otherRepo = 'acme/retry-docket-other';

let council: FakeCouncil;
let lastPrNumber = 0;

beforeAll(async () => {
  council = await fakeCouncil();
});

afterAll(async () => {
  await council.prisma.case.deleteMany({ where: { repo: { in: [repo, otherRepo] } } });
  await council.close();
});

// Every case takes its own pull request unless told otherwise, so no test sees another's cases.
const createCase = (data: Parameters<FakeCouncil['createCase']>[0] = {}) => {
  lastPrNumber += 1;

  return council.createCase({ repo, prNumber: lastPrNumber, status: 'FAILED_PERMANENT', ...data });
};

const rowOf = (caseId: number) => council.prisma.case.findUniqueOrThrow({ where: { id: caseId } });

const failure = () => ({
  retryCount: 3,
  nextRetryAt: new Date(Date.now() + 60_000),
  lastError: 'the engine failed',
  lockedAt: new Date(),
});

describe('DocketService.retryCase on a failed case', () => {
  it.each(['FAILED_PERMANENT', 'RETRY_WAIT'] as const)(
    'queues a %s case again and clears its failure',
    async (status) => {
      const caseId = await createCase({ status, ...failure() });

      await expect(council.docket.retryCase(caseId)).resolves.toStrictEqual({ caseId });

      await expect(rowOf(caseId)).resolves.toMatchObject({
        status: 'QUEUED',
        retryCount: 0,
        nextRetryAt: null,
        lastError: null,
        lockedAt: null,
      });
    }
  );
});

describe('DocketService.retryCase on a half-debated case', () => {
  it('keeps the turn, the commits, the claims and the events', async () => {
    const caseId = await createCase({
      currentTurn: 2,
      nextRole: 'ATTORNEY',
      headSha: 'c'.repeat(40),
      baseSha: 'd'.repeat(40),
      claims: {
        create: {
          code: 'C1',
          filePath: 'src/a.ts',
          severity: 'WARNING',
          title: 'Title',
          objection: 'Objection',
        },
      },
      events: { create: { turn: 1, role: 'PROSECUTOR', payload: { claims: [] } } },
    });
    const { claims, events } = (await council.docket.load(caseId))!;

    await council.docket.retryCase(caseId);

    await expect(council.docket.load(caseId)).resolves.toMatchObject({
      currentTurn: 2,
      nextRole: 'ATTORNEY',
      headSha: 'c'.repeat(40),
      baseSha: 'd'.repeat(40),
      claims,
      events,
    });
  });
});

describe('DocketService.retryCase on a case that has not failed', () => {
  it.each([
    'QUEUED',
    'IN_PROGRESS',
    'AWAITING_JUDGE',
    'RESOLVED_APPROVED',
    'RESOLVED_CHANGES_REQUESTED',
    'RESOLVED_COMMENTED',
    'SUPERSEDED',
  ] as const)('refuses a %s case and leaves it as it is', async (status) => {
    const caseId = await createCase({ status, ...failure() });
    const before = await rowOf(caseId);

    await expect(council.docket.retryCase(caseId)).resolves.toStrictEqual({
      refused: `case ${caseId} is ${status}; only RETRY_WAIT and FAILED_PERMANENT cases can be retried`,
    });

    await expect(rowOf(caseId)).resolves.toStrictEqual(before);
  });
});

const newerCaseOfSamePullRequest = async (caseId: number, data: object = {}) => {
  const { prNumber } = await rowOf(caseId);

  return council.createCase({ repo, prNumber, status: 'SUPERSEDED', ...data });
};

describe('DocketService.retryCase next to other cases', () => {
  it('refuses a case that is not the newest of its pull request, naming the newest', async () => {
    const caseId = await createCase();
    await newerCaseOfSamePullRequest(caseId);
    const newestId = await newerCaseOfSamePullRequest(caseId);
    const before = await rowOf(caseId);

    await expect(council.docket.retryCase(caseId)).resolves.toStrictEqual({
      refused: `case ${caseId} is not the newest of its pull request; case ${newestId} is`,
    });

    await expect(rowOf(caseId)).resolves.toStrictEqual(before);
  });
});

describe('DocketService.retryCase next to cases that do not stand in its way', () => {
  it('retries a case though another repository and another pull request have newer ones', async () => {
    const caseId = await createCase();
    const { prNumber } = await rowOf(caseId);
    await council.createCase({ repo: otherRepo, prNumber });
    await createCase();

    await expect(council.docket.retryCase(caseId)).resolves.toStrictEqual({ caseId });
  });

  it('retries the newest case of a pull request that has an older one', async () => {
    const olderId = await createCase();
    const caseId = await newerCaseOfSamePullRequest(olderId, { status: 'FAILED_PERMANENT' });

    await expect(council.docket.retryCase(caseId)).resolves.toStrictEqual({ caseId });
  });
});

/** Moves the case to `SUPERSEDED` in the retry's own transaction, just before its update. */
const supersedeBeforeUpdate = (caseId: number) => {
  const transaction = council.prisma.$transaction.bind(council.prisma);

  return jest.spyOn(council.prisma, '$transaction').mockImplementationOnce((work) =>
    transaction((tx) =>
      work({
        case: {
          findUnique: tx.case.findUnique.bind(tx.case),
          findFirst: tx.case.findFirst.bind(tx.case),
          findFirstOrThrow: tx.case.findFirstOrThrow.bind(tx.case),
          updateMany: async (args: Parameters<typeof tx.case.updateMany>[0]) => {
            await tx.case.update({ where: { id: caseId }, data: { status: 'SUPERSEDED' } });

            return tx.case.updateMany(args);
          },
        },
      } as unknown as typeof tx)
    )
  );
};

describe('DocketService.retryCase on a case that changes while it is retried', () => {
  it('refuses, and does not overwrite the new status', async () => {
    const caseId = await createCase();
    supersedeBeforeUpdate(caseId);

    await expect(council.docket.retryCase(caseId)).resolves.toStrictEqual({
      refused: `case ${caseId} changed while it was being retried`,
    });

    await expect(rowOf(caseId)).resolves.toMatchObject({ status: 'SUPERSEDED' });
  });
});

describe('DocketService.retryCase called twice at once', () => {
  // Connecting on the first query would let one call finish before the other reads.
  beforeAll(async () => {
    await council.prisma.$connect();
  });

  it('accepts one call and refuses the other', async () => {
    const caseId = await createCase();

    const answers = await Promise.all([
      council.docket.retryCase(caseId),
      council.docket.retryCase(caseId),
    ]);

    expect(answers).toStrictEqual([{ caseId }, { refused: expect.any(String) }]);
  });
});

describe('DocketService.retryCase on an unknown id', () => {
  it('gives null', async () => {
    await expect(council.docket.retryCase(2_147_483_647)).resolves.toBeNull();
  });
});
