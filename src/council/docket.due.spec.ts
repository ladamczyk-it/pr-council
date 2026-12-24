import { fakeCouncil, type FakeCouncil } from '../../test/helpers/fakeCouncil.js';

let council: FakeCouncil;

beforeAll(async () => {
  council = await fakeCouncil();
});

afterAll(async () => {
  await council.close();
});

const secondsFromNow = (seconds: number) => new Date(Date.now() + seconds * 1000);

// The database is shared, so only this spec's cases are looked at.
const dueAmong = async (ids: number[]) =>
  (await council.docket.dueCaseIds()).filter((id) => ids.includes(id));

describe('DocketService.dueCaseIds', () => {
  it('gives a RETRY_WAIT case only when its retry time has passed', async () => {
    const passed = await council.createCase({
      status: 'RETRY_WAIT',
      nextRetryAt: secondsFromNow(-5),
    });
    const ahead = await council.createCase({
      status: 'RETRY_WAIT',
      nextRetryAt: secondsFromNow(5),
    });
    const unset = await council.createCase({ status: 'RETRY_WAIT', nextRetryAt: null });

    await expect(dueAmong([passed, ahead, unset])).resolves.toStrictEqual([passed]);
  });
});

const minutesAgo = (minutes: number, seconds = 0) => secondsFromNow(-(minutes * 60 + seconds));
const running = ['IN_PROGRESS', 'AWAITING_JUDGE'] as const;

describe('DocketService.dueCaseIds on a case somebody has taken', () => {
  it.each(running)('gives a %s case only when its lock is 10 minutes old', async (status) => {
    const stale = await council.createCase({ status, lockedAt: minutesAgo(10, 5) });
    const fresh = await council.createCase({ status, lockedAt: minutesAgo(9, 55) });

    await expect(dueAmong([stale, fresh])).resolves.toStrictEqual([stale]);
  });
});

describe('DocketService.dueCaseIds on a stale case that has used its retries', () => {
  it.each(running)('gives a %s case with 10 retries', async (status) => {
    const id = await council.createCase({ status, retryCount: 10, lockedAt: minutesAgo(10, 5) });

    await expect(dueAmong([id])).resolves.toStrictEqual([id]);
  });
});

describe('DocketService.dueCaseIds on a QUEUED case', () => {
  it('gives it only when its last update is 10 minutes old', async () => {
    const stale = await council.createCase({ updatedAt: minutesAgo(10, 5) });
    const fresh = await council.createCase({
      createdAt: minutesAgo(60),
      updatedAt: minutesAgo(9, 55),
    });

    await expect(dueAmong([stale, fresh])).resolves.toStrictEqual([stale]);
  });
});

describe('DocketService.dueCaseIds on a case that is over', () => {
  it.each([
    'SUPERSEDED',
    'RESOLVED_APPROVED',
    'RESOLVED_CHANGES_REQUESTED',
    'RESOLVED_COMMENTED',
    'FAILED_PERMANENT',
  ] as const)('leaves out a %s case with every date an hour old', async (status) => {
    const hourAgo = minutesAgo(60);
    const id = await council.createCase({
      status,
      createdAt: hourAgo,
      updatedAt: hourAgo,
      lockedAt: hourAgo,
      nextRetryAt: hourAgo,
      resolvedAt: hourAgo,
    });

    await expect(dueAmong([id])).resolves.toStrictEqual([]);
  });
});

describe('DocketService.dueCaseIds with several cases due', () => {
  it('gives the ids in ascending order', async () => {
    const lower = await council.createCase({
      status: 'RETRY_WAIT',
      nextRetryAt: minutesAgo(0, 5),
    });
    const higher = await council.createCase({
      status: 'RETRY_WAIT',
      nextRetryAt: minutesAgo(60),
    });

    await expect(dueAmong([higher, lower])).resolves.toStrictEqual([lower, higher]);
  });
});
