import { setImmediate } from 'node:timers/promises';

import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';
import { SchedulerRegistry } from '@nestjs/schedule';

import { RetrySweeperService } from './retry-sweeper.service.js';

import type { CouncilConfig } from '#src/config/council-config.dto.js';
import type { DocketService } from '#src/council/docket.service.js';
import type { CouncilQueue } from '#src/queue/council-queue.js';

let dueCaseIds: ReturnType<typeof jest.fn<DocketService['dueCaseIds']>>;
let enqueue: ReturnType<typeof jest.fn<CouncilQueue['enqueue']>>;
let schedulerRegistry: SchedulerRegistry;

const sweeper = (pollCron = '0 0 3 * * *') =>
  new RetrySweeperService(
    { dueCaseIds } as unknown as DocketService,
    { enqueue } as unknown as CouncilQueue,
    { retry: { poll_cron: pollCron } } as CouncilConfig,
    schedulerRegistry
  );

beforeEach(() => {
  dueCaseIds = jest.fn<DocketService['dueCaseIds']>().mockResolvedValue([3, 5, 8]);
  enqueue = jest.fn<CouncilQueue['enqueue']>().mockResolvedValue();
  schedulerRegistry = new SchedulerRegistry();
});

afterEach(() => {
  for (const job of schedulerRegistry.getCronJobs().values()) {
    void job.stop();
  }
  jest.restoreAllMocks();
});

describe('RetrySweeperService.sweep', () => {
  it('enqueues the due ids in order', async () => {
    await sweeper().sweep();

    expect(enqueue.mock.calls).toStrictEqual([[3], [5], [8]]);
  });

  it('stops at the first enqueue that rejects, logs one error and resolves', async () => {
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    enqueue.mockResolvedValueOnce().mockRejectedValueOnce(new Error('Redis is down'));

    await expect(sweeper().sweep()).resolves.toBeUndefined();

    expect(enqueue.mock.calls).toStrictEqual([[3], [5]]);
    expect(logged).toHaveBeenCalledTimes(1);
  });
});

describe('RetrySweeperService.onApplicationBootstrap', () => {
  it('registers an active retry-sweeper job with the configured poll_cron', () => {
    sweeper('0 15 4 * * *').onApplicationBootstrap();

    const job = schedulerRegistry.getCronJob('retry-sweeper');

    expect(job.isActive).toBe(true);
    expect(job.cronTime.source).toBe('0 15 4 * * *');
  });
});

const fireRegisteredJob = async () => {
  sweeper().onApplicationBootstrap();
  await schedulerRegistry.getCronJob('retry-sweeper').fireOnTick();
  // The job does not wait for the sweep it starts.
  await setImmediate();
};

describe('the registered retry-sweeper job', () => {
  it('enqueues the due ids when it fires', async () => {
    await fireRegisteredJob();

    expect(enqueue.mock.calls).toStrictEqual([[3], [5], [8]]);
  });

  it('logs the message of a sweep that rejects', async () => {
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    dueCaseIds.mockRejectedValue(new Error('the database is locked'));

    await expect(fireRegisteredJob()).resolves.toBeUndefined();

    expect(logged).toHaveBeenCalledWith(expect.stringContaining('the database is locked'));
  });
});

describe('RetrySweeperService.onApplicationBootstrap with an invalid poll_cron', () => {
  it('throws and registers no job', () => {
    expect(() => sweeper('not a cron').onApplicationBootstrap()).toThrow(/Unknown alias/u);

    expect(schedulerRegistry.getCronJobs().size).toBe(0);
  });
});
