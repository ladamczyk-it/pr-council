import { setImmediate } from 'node:timers/promises';

import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';

import { CouncilQueue } from './council-queue.js';

import type { CouncilProcessor } from './council.processor.js';

let process: ReturnType<typeof jest.fn<CouncilProcessor['process']>>;
let queue: CouncilQueue;

beforeEach(() => {
  process = jest.fn<CouncilProcessor['process']>().mockResolvedValue();
  queue = new CouncilQueue({ process } as unknown as CouncilProcessor);
});

afterEach(() => {
  jest.restoreAllMocks();
});

/** The next run lasts until the returned function is called. */
const holdNextRun = () => {
  let release!: () => void;
  process.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      release = resolve;
    })
  );

  return release;
};

describe('CouncilQueue.enqueue', () => {
  it('runs the cases one at a time, in order', async () => {
    const release = holdNextRun();
    queue.enqueue(2);
    queue.enqueue(1);
    await setImmediate();
    expect(process.mock.calls).toStrictEqual([[2]]);

    release();
    await setImmediate();

    expect(process.mock.calls).toStrictEqual([[2], [1]]);
  });

  it('ignores a case that already runs or waits', async () => {
    const release = holdNextRun();
    queue.enqueue(1);
    await setImmediate();
    queue.enqueue(1);
    queue.enqueue(2);
    queue.enqueue(2);

    release();
    await setImmediate();

    expect(process.mock.calls).toStrictEqual([[1], [2]]);
  });

  it('runs a case again once its run has ended', async () => {
    queue.enqueue(1);
    await setImmediate();

    queue.enqueue(1);
    await setImmediate();

    expect(process.mock.calls).toStrictEqual([[1], [1]]);
  });
});

describe('a run that rejects', () => {
  it('is logged with the case id, and stops neither the next case nor a new try', async () => {
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const lost = new Error('the database is gone');
    process.mockRejectedValueOnce(lost);

    queue.enqueue(1);
    queue.enqueue(2);
    await setImmediate();
    queue.enqueue(1);
    await setImmediate();

    expect(logged.mock.calls).toStrictEqual([['Case 1: the database is gone', lost.stack]]);
    expect(process.mock.calls).toStrictEqual([[1], [2], [1]]);
  });
});
