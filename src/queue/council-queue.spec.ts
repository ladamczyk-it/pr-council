import { strictEqual } from 'node:assert';
import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';

import { jest } from '@jest/globals';
import { Queue, Worker } from 'bullmq';

import { CouncilQueue, councilQueueName } from './council-queue.js';

const connection = {
  host: process.env.REDIS_HOST,
  port: Number(process.env.REDIS_PORT),
  db: Number(process.env.REDIS_DB),
};

describe('CouncilQueue with real Redis', () => {
  let queue: Queue;
  let councilQueue: CouncilQueue;
  let worker: Worker | undefined;

  const removeJobs = async () => {
    for (const caseId of [900001, 900002, 900003, 900004]) {
      await queue.remove(`case-${caseId}`);
    }
  };

  beforeAll(async () => {
    // Guards the development database against this spec's removals.
    strictEqual(process.env.REDIS_DB, '1');
    queue = new Queue(councilQueueName, { connection });
    councilQueue = new CouncilQueue(queue);
    await removeJobs();
  });

  afterEach(async () => {
    await worker?.close(true);
    worker = undefined;
    await removeJobs();
  });

  afterAll(async () => {
    await queue.close();
  });

  it('runs a case again when it is enqueued after its job has completed', async () => {
    const runs: number[] = [];
    worker = new Worker(
      councilQueueName,
      (job) => {
        runs.push(job.data.caseId);
        return Promise.resolve();
      },
      { connection }
    );

    for (let run = 0; run < 2; run += 1) {
      const completed = once(worker, 'completed');
      await councilQueue.enqueue(900002);
      await completed;
    }

    expect(runs).toStrictEqual([900002, 900002]);
  });

  it('runs a case again when it is enqueued after its job has thrown', async () => {
    const runs: number[] = [];
    worker = new Worker(
      councilQueueName,
      (job) => {
        runs.push(job.data.caseId);
        return Promise.reject(new Error('the debate failed'));
      },
      { connection }
    );

    for (let run = 0; run < 2; run += 1) {
      const failed = once(worker, 'failed');
      await councilQueue.enqueue(900003);
      await failed;
    }

    expect(runs).toStrictEqual([900003, 900003]);
  });

  it('keeps one waiting job for a case enqueued twice', async () => {
    await councilQueue.enqueue(900001);
    await councilQueue.enqueue(900001);

    const waiting = await queue.getWaiting();

    expect(waiting.map(({ id, data }) => ({ id, data }))).toStrictEqual([
      { id: 'case-900001', data: { caseId: 900001 } },
    ]);
  });

  it('resolves and adds no second job for a case whose job is active', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    worker = new Worker(councilQueueName, () => held, { connection });
    const active = once(worker, 'active');
    const completed = once(worker, 'completed');
    await councilQueue.enqueue(900004);
    await active;

    try {
      await expect(councilQueue.enqueue(900004)).resolves.toBeUndefined();

      const jobs = await queue.getJobs();
      expect(jobs.filter(({ data }) => data.caseId === 900004)).toHaveLength(1);
    } finally {
      // A held job stays locked, and a locked job cannot be removed.
      release();
      await completed;
    }
  });

  it('tries a job once and keeps it neither when it completes nor when it fails', async () => {
    await councilQueue.enqueue(900001);

    const job = await queue.getJob('case-900001');

    expect(job?.opts).toMatchObject({ attempts: 1, removeOnComplete: true, removeOnFail: true });
  });
});

const queueWithAdd = (add: () => Promise<unknown>) => new CouncilQueue({ add } as unknown as Queue);

describe('CouncilQueue time limit', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives up after 5 seconds when Redis does not answer', async () => {
    const outcome = jest.fn<(error: Error) => void>();
    const enqueued = queueWithAdd(() => new Promise(jest.fn()))
      .enqueue(900001)
      .then(() => outcome(new Error('resolved')), outcome);

    await jest.advanceTimersByTimeAsync(4999);
    expect(outcome).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1);
    await enqueued;
    expect(outcome.mock.calls[0]?.[0].message).toBe('Redis did not answer within 5 seconds');
  });

  it('leaves no unhandled rejection when Redis fails after the time limit', async () => {
    let fail!: (error: Error) => void;
    const enqueued = queueWithAdd(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        })
    ).enqueue(900001);
    await Promise.all([
      expect(enqueued).rejects.toThrow('Redis did not answer within 5 seconds'),
      jest.advanceTimersByTimeAsync(5000),
    ]);

    fail(new Error('connection lost'));
    // Jest's own handler is what fails this test on an unhandled rejection: a listener added here
    // would sit on the sandbox `process`, which never sees the event.
    // Node reports it only once the microtask queue has drained.
    jest.useRealTimers();
    await setImmediate();
  });

  it('passes an early error on unchanged and leaves no timer', async () => {
    const error = new Error('connection refused');

    await expect(queueWithAdd(() => Promise.reject(error)).enqueue(900001)).rejects.toBe(error);

    expect(jest.getTimerCount()).toBe(0);
  });
});
