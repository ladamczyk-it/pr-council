import { strictEqual } from 'node:assert';
import { setTimeout as sleep } from 'node:timers/promises';

import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Queue } from 'bullmq';

import { DocketService } from '#src/council/docket.service.js';
import { OrchestratorService } from '#src/council/orchestrator.service.js';
import { PrismaService } from '#src/prisma/prisma.service.js';
import { CouncilQueue } from '#src/queue/council-queue.js';
import { RetrySweeperService } from '#src/scheduler/retry-sweeper.service.js';

import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';
import type { Prisma } from '#generated/prisma/client.js';

let app: INestApplication;
let closing: Promise<void> | undefined;
// Reads and cleans up after `app.close()`, when the app's own connection is gone.
let database: PrismaService;
let queue: Queue;
const releases: (() => void)[] = [];
let run: jest.SpiedFunction<OrchestratorService['run']>;
const createdIds: number[] = [];

beforeAll(async () => {
  // Guards the development queue against this spec's `obliterate`.
  strictEqual(process.env.REDIS_DB, '1');
  database = new PrismaService();
  queue = new Queue('pr-council', {
    connection: {
      host: process.env.REDIS_HOST,
      port: Number(process.env.REDIS_PORT),
      db: Number(process.env.REDIS_DB),
    },
  });
  await queue.obliterate({ force: true });
});

beforeEach(async () => {
  closing = undefined;
  app = await getApp();
  // A minute tick would otherwise stand in for the explicit `sweep()` of a test.
  await app.get(SchedulerRegistry).getCronJob('retry-sweeper').stop();
  run = jest.spyOn(app.get(OrchestratorService), 'run');
});

afterEach(async () => {
  // A run still held would keep a failing test's app from closing.
  releases.splice(0).forEach((release) => release());
  await (closing ?? app.close());
  // A job dropped by a stop stays active, and would swallow a later enqueue of the same case id.
  await queue.obliterate({ force: true });
  await database.case.deleteMany({ where: { id: { in: createdIds } } });
  jest.restoreAllMocks();
});

afterAll(async () => {
  await queue.close();
  await database.$disconnect();
});

const createCase = async (overrides: Partial<Prisma.CaseCreateInput> = {}) => {
  const { id } = await app.get(PrismaService).case.create({
    data: {
      repo: 'acme/shop',
      prNumber: 1,
      baseSha: 'a',
      headSha: 'b',
      headRef: 'feature',
      prTitle: 'Title',
      ...overrides,
    },
  });
  createdIds.push(id);

  return id;
};

/** Whether `condition` came true before the limit. */
const becomesTrue = async (
  condition: () => boolean | Promise<boolean>,
  limitInMilliseconds = 3000
) => {
  const deadline = Date.now() + limitInMilliseconds;

  while (!(await condition()) && Date.now() < deadline) {
    await sleep(10);
  }

  return condition();
};

const isRun = (caseId: number) => run.mock.calls.some(([ran]) => ran === caseId);

describe('the app under this spec', () => {
  it('has no live retry sweeper, so only an explicit sweep enqueues', () => {
    expect(app.get(SchedulerRegistry).getCronJob('retry-sweeper').isActive).toBe(false);
  });
});

describe('an enqueued case', () => {
  it('is run by the app with its id, and is in progress and locked', async () => {
    const id = await createCase();

    await app.get(CouncilQueue).enqueue(id);

    await expect(becomesTrue(() => isRun(id))).resolves.toBe(true);
    await expect(app.get(PrismaService).case.findUnique({ where: { id } })).resolves.toMatchObject({
      status: 'IN_PROGRESS',
      lockedAt: expect.any(Date),
    });
  });
});

/** A run of `caseId` that lasts until `resolve` or `reject` is called. Other cases' runs end at once. */
const holdRun = (caseId: number) => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  run.mockImplementation((ran) => (ran === caseId ? promise : Promise.resolve()));
  releases.push(resolve);

  return { resolve, reject };
};

describe('two enqueued cases', () => {
  it('runs the second only once the run of the first has resolved', async () => {
    const first = await createCase();
    const second = await createCase();
    const held = holdRun(first);

    await app.get(CouncilQueue).enqueue(first);
    await app.get(CouncilQueue).enqueue(second);

    await expect(becomesTrue(() => isRun(first))).resolves.toBe(true);
    await expect(becomesTrue(() => isRun(second), 500)).resolves.toBe(false);
    held.resolve();
    await expect(becomesTrue(() => isRun(second))).resolves.toBe(true);
  });
});

const rowOf = (caseId: number) => database.case.findUniqueOrThrow({ where: { id: caseId } });

describe('stopping the app during a run that never ends', () => {
  it('does not wait for the run, and leaves the row as it was', async () => {
    const id = await createCase();
    holdRun(id);
    await app.get(CouncilQueue).enqueue(id);
    await expect(becomesTrue(() => isRun(id))).resolves.toBe(true);
    const { status, retryCount, lockedAt } = await rowOf(id);

    closing = app.close();

    const limit = new AbortController();
    const outcome = await Promise.race([
      closing.then(() => 'closed'),
      sleep(3000, 'still open', { signal: limit.signal }),
    ]);
    limit.abort();
    expect(outcome).toBe('closed');
    await expect(rowOf(id)).resolves.toMatchObject({
      status,
      retryCount,
      lockedAt,
      lastError: null,
    });
  });
});

describe('a run that rejects once the app is stopping', () => {
  it('records no failure', async () => {
    const id = await createCase();
    const held = holdRun(id);
    await app.get(CouncilQueue).enqueue(id);
    await expect(becomesTrue(() => isRun(id))).resolves.toBe(true);

    closing = app.close();
    await closing;
    held.reject(new Error('the database is closed'));
    // Long enough for a failure to be written, if one were.
    await sleep(500);

    await expect(rowOf(id)).resolves.toMatchObject({ status: 'IN_PROGRESS', lastError: null });
  });
});

describe('a failure that cannot be saved', () => {
  it('is logged by the failed handler of the worker, with the case id', async () => {
    const id = await createCase();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    run.mockRejectedValue(new Error('the debate failed'));
    jest
      .spyOn(app.get(DocketService), 'saveFailure')
      .mockRejectedValue(new Error('the database is gone'));

    await app.get(CouncilQueue).enqueue(id);

    await expect(becomesTrue(() => error.mock.calls.length > 0)).resolves.toBe(true);
    expect(error.mock.calls).toStrictEqual([
      [`Case ${id}: the database is gone`, expect.any(String)],
    ]);
  });
});

const elevenMinutesAgo = () => new Date(Date.now() - 11 * 60 * 1000);

/** A case whose run died at turn 2, leaving a stale lock. */
const createCrashedCase = (retryCount = 0) =>
  createCase({ status: 'IN_PROGRESS', currentTurn: 2, lockedAt: elevenMinutesAgo(), retryCount });

describe('a sweep over a crashed case', () => {
  it('runs it once more, counting one retry and keeping its turn', async () => {
    const id = await createCrashedCase();

    await app.get(RetrySweeperService).sweep();

    await expect(becomesTrue(() => isRun(id))).resolves.toBe(true);
    // Long enough for a second run to start, if one were queued.
    await sleep(500);
    expect(run.mock.calls.filter(([ran]) => ran === id)).toHaveLength(1);
    await expect(rowOf(id)).resolves.toMatchObject({ retryCount: 1, currentTurn: 2 });
  });

  it('fails it for good, without running it, when no retry is left', async () => {
    const id = await createCrashedCase(10);

    await app.get(RetrySweeperService).sweep();

    await expect(
      becomesTrue(async () => (await rowOf(id)).status === 'FAILED_PERMANENT')
    ).resolves.toBe(true);
    // Long enough for a run to start, if one were.
    await sleep(500);
    expect(isRun(id)).toBe(false);
  });
});

describe('a sweep over a queued case that lost its job', () => {
  it('runs it, counting no retry', async () => {
    const id = await createCase({ updatedAt: elevenMinutesAgo() });

    await app.get(RetrySweeperService).sweep();

    await expect(becomesTrue(() => isRun(id))).resolves.toBe(true);
    await expect(rowOf(id)).resolves.toMatchObject({ retryCount: 0 });
  });
});
