import { strictEqual } from 'node:assert';
import { setTimeout as sleep } from 'node:timers/promises';

import { jest } from '@jest/globals';
import { Queue } from 'bullmq';

import { OrchestratorService } from '#src/council/orchestrator.service.js';
import { PrismaService } from '#src/prisma/prisma.service.js';
import { CouncilQueue } from '#src/queue/council-queue.js';

import { getApp } from './helpers/getApp.js';

import type { INestApplication } from '@nestjs/common';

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

const createCase = async () => {
  const { id } = await app.get(PrismaService).case.create({
    data: {
      repo: 'acme/shop',
      prNumber: 1,
      baseSha: 'a',
      headSha: 'b',
      headRef: 'feature',
      prTitle: 'Title',
    },
  });
  createdIds.push(id);

  return id;
};

/** Whether `condition` came true before the limit. */
const becomesTrue = async (condition: () => boolean, limitMs = 3000) => {
  const deadline = Date.now() + limitMs;

  while (!condition() && Date.now() < deadline) {
    await sleep(10);
  }

  return condition();
};

const isRun = (caseId: number) => run.mock.calls.some(([ran]) => ran === caseId);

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
