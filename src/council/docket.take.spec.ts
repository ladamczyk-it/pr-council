import { DocketService } from '#src/council/docket.service.js';
import { PrismaService } from '#src/prisma/prisma.service.js';

import { fakeCouncil, type FakeCouncil } from '../../test/helpers/fakeCouncil.js';

let council: FakeCouncil;

beforeAll(async () => {
  council = await fakeCouncil();
});

afterAll(async () => {
  await council.close();
});

describe('DocketService.takeCase', () => {
  it('takes a QUEUED case and keeps its retry count', async () => {
    const id = await council.createCase({ retryCount: 3 });
    const before = Date.now();

    await expect(council.docket.takeCase(id, 10)).resolves.toStrictEqual({
      status: 'IN_PROGRESS',
      retryCount: 3,
    });

    const loaded = await council.docket.load(id);
    expect(loaded).toMatchObject({ status: 'IN_PROGRESS', retryCount: 3 });
    expect(loaded?.lockedAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(loaded?.lockedAt?.getTime()).toBeLessThan(before + 1000);
  });
});

const minutesAgo = (minutes: number, seconds: number) =>
  new Date(Date.now() - (minutes * 60 + seconds) * 1000);

describe('DocketService.takeCase before the judge', () => {
  it.each(['RETRY_WAIT', 'AWAITING_JUDGE'] as const)(
    'takes a %s case as AWAITING_JUDGE',
    async (status) => {
      const id = await council.createCase({
        status,
        nextRole: 'JUDGE',
        nextRetryAt: minutesAgo(0, 5),
        lockedAt: minutesAgo(10, 5),
      });

      await expect(council.docket.takeCase(id, 10)).resolves.toMatchObject({
        status: 'AWAITING_JUDGE',
      });
      await expect(council.docket.load(id)).resolves.toMatchObject({ status: 'AWAITING_JUDGE' });
    }
  );
});

const secondsFromNow = (seconds: number) => new Date(Date.now() + seconds * 1000);

describe('DocketService.takeCase on a case waiting for a retry', () => {
  it('takes a case whose retry is due and keeps its retry count', async () => {
    const id = await council.createCase({
      status: 'RETRY_WAIT',
      retryCount: 2,
      nextRetryAt: secondsFromNow(-5),
    });

    await expect(council.docket.takeCase(id, 10)).resolves.toStrictEqual({
      status: 'IN_PROGRESS',
      retryCount: 2,
    });
  });

  it.each([
    ['is 5 seconds ahead', () => secondsFromNow(5)],
    ['is not set', () => null],
  ])('leaves a case whose retry %s', async (_when, nextRetryAt) => {
    const id = await council.createCase({ status: 'RETRY_WAIT', nextRetryAt: nextRetryAt() });
    const before = await council.docket.load(id);

    await expect(council.docket.takeCase(id, 10)).resolves.toBeNull();

    await expect(council.docket.load(id)).resolves.toStrictEqual(before);
  });
});

const silentStop = 'the run stopped without recording an error';
const running = ['IN_PROGRESS', 'AWAITING_JUDGE'] as const;

describe('DocketService.takeCase on a stale case', () => {
  it.each(running)('takes a stale %s case and counts a retry', async (status) => {
    const id = await council.createCase({ status, retryCount: 2, lockedAt: minutesAgo(10, 5) });
    const before = Date.now();

    await expect(council.docket.takeCase(id, 10)).resolves.toStrictEqual({
      status: 'IN_PROGRESS',
      retryCount: 3,
    });

    const loaded = await council.docket.load(id);
    expect(loaded).toMatchObject({ status: 'IN_PROGRESS', retryCount: 3, lastError: silentStop });
    expect(loaded?.lockedAt?.getTime()).toBeGreaterThanOrEqual(before);
  });
});

describe('DocketService.takeCase on a case somebody is working on', () => {
  it.each(
    running.flatMap((status) => [
      [status, 'locked 9 minutes and 55 seconds ago', () => minutesAgo(9, 55)] as const,
      [status, 'without a lock', () => null] as const,
    ])
  )('leaves a %s case %s', async (status, _lock, lockedAt) => {
    const id = await council.createCase({ status, lockedAt: lockedAt() });
    const before = await council.docket.load(id);

    await expect(council.docket.takeCase(id, 10)).resolves.toBeNull();

    await expect(council.docket.load(id)).resolves.toStrictEqual(before);
  });
});

describe('DocketService.takeCase on a stale case near the retry limit', () => {
  it('takes a case that has one retry left', async () => {
    const id = await council.createCase({
      status: 'IN_PROGRESS',
      retryCount: 9,
      lockedAt: minutesAgo(10, 5),
    });

    await expect(council.docket.takeCase(id, 10)).resolves.toStrictEqual({
      status: 'IN_PROGRESS',
      retryCount: 10,
    });
  });

  it.each(running)('fails a %s case that has used its retries', async (status) => {
    const lockedAt = minutesAgo(10, 5);
    const id = await council.createCase({ status, retryCount: 10, lockedAt });

    await expect(council.docket.takeCase(id, 10)).resolves.toStrictEqual({
      status: 'FAILED_PERMANENT',
      retryCount: 10,
    });

    await expect(council.docket.load(id)).resolves.toMatchObject({
      status: 'FAILED_PERMANENT',
      retryCount: 10,
      lastError: silentStop,
      lockedAt,
    });
  });
});

const over = [
  'SUPERSEDED',
  'RESOLVED_APPROVED',
  'RESOLVED_CHANGES_REQUESTED',
  'RESOLVED_COMMENTED',
  'FAILED_PERMANENT',
] as const;

describe('DocketService.takeCase on a case that cannot be taken', () => {
  it.each(over)('leaves a %s case', async (status) => {
    const id = await council.createCase({
      status,
      nextRetryAt: minutesAgo(0, 5),
      lockedAt: minutesAgo(10, 5),
    });
    const before = await council.docket.load(id);

    await expect(council.docket.takeCase(id, 10)).resolves.toBeNull();

    await expect(council.docket.load(id)).resolves.toStrictEqual(before);
  });

  it('gives null for an unknown id', async () => {
    await expect(council.docket.takeCase(2_000_000_000, 10)).resolves.toBeNull();
  });
});

describe('DocketService.takeCase by two workers at once', () => {
  const prisma = new PrismaService();
  const otherWorker = new DocketService(prisma);

  // Connecting on the first query would let the other worker finish before this one reads.
  beforeAll(async () => {
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it.each([
    ['a QUEUED case', { status: 'QUEUED' }, 0],
    ['a stale case', { status: 'IN_PROGRESS', lockedAt: minutesAgo(10, 5) }, 1],
  ] as const)('gives %s to exactly one', async (_what, data, retryCount) => {
    const id = await council.createCase(data);

    const taken = await Promise.all([
      council.docket.takeCase(id, 10),
      otherWorker.takeCase(id, 10),
    ]);

    expect(taken.filter(Boolean)).toStrictEqual([{ status: 'IN_PROGRESS', retryCount }]);
    await expect(council.docket.load(id)).resolves.toMatchObject({ retryCount });
  });
});

const nextRetryAt = new Date('2030-01-01T00:00:00Z');
const retry = {
  status: 'RETRY_WAIT',
  retryCount: 3,
  nextRetryAt,
  lastError: 'The CLI timed out.',
} as const;

describe('DocketService.saveFailure', () => {
  it.each(running)('stores a retry for a %s case', async (status) => {
    const lockedAt = minutesAgo(1, 0);
    const id = await council.createCase({ status, retryCount: 2, lockedAt });

    await expect(council.docket.saveFailure(id, 2, retry)).resolves.toBe(true);

    await expect(council.docket.load(id)).resolves.toMatchObject({ ...retry, lockedAt });
  });
});

describe('DocketService.saveFailure by a process that lost the case', () => {
  it('refuses an outdated retry count', async () => {
    const id = await council.createCase({ status: 'IN_PROGRESS', retryCount: 3 });
    const before = await council.docket.load(id);

    await expect(council.docket.saveFailure(id, 2, retry)).resolves.toBe(false);

    await expect(council.docket.load(id)).resolves.toStrictEqual(before);
  });
});

describe('DocketService.saveFailure on a case nobody is working on', () => {
  it.each([...over, 'QUEUED', 'RETRY_WAIT'] as const)('leaves a %s case', async (status) => {
    const id = await council.createCase({ status, retryCount: 2 });
    const before = await council.docket.load(id);

    await expect(council.docket.saveFailure(id, 2, retry)).resolves.toBe(false);
    await expect(
      council.docket.saveFailure(id, 2, { status: 'FAILED_PERMANENT', lastError: 'Gone.' })
    ).resolves.toBe(false);

    await expect(council.docket.load(id)).resolves.toStrictEqual(before);
  });
});

describe('DocketService.saveFailure with a long error', () => {
  it('stores the first 1000 characters', async () => {
    const id = await council.createCase({ status: 'IN_PROGRESS', retryCount: 10 });
    const lastError = 'a'.repeat(1000) + 'b'.repeat(500);

    await expect(
      council.docket.saveFailure(id, 10, { status: 'FAILED_PERMANENT', lastError })
    ).resolves.toBe(true);

    await expect(council.docket.load(id)).resolves.toMatchObject({
      status: 'FAILED_PERMANENT',
      retryCount: 10,
      lastError: 'a'.repeat(1000),
    });
  });
});
