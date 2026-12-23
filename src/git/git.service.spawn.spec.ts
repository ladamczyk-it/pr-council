import { EventEmitter } from 'node:events';

import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';
import type { CouncilConfig } from '#src/config/council-config.dto.js';

// Out of file handles, Node returns a child with no pid and no streams, and only emits 'error'.
const spawn = jest.fn(() => {
  const child = new EventEmitter();
  process.nextTick(() =>
    child.emit('error', Object.assign(new Error('spawn git EMFILE'), { code: 'EMFILE' }))
  );

  return child;
});
const actual = await import('node:child_process');
jest.unstable_mockModule('node:child_process', () => ({ ...actual, spawn }));
const { GitService } = await import('./git.service.js');

describe('GitService spawn', () => {
  it('is retryable when there is no file handle left to start git with', async () => {
    const service = new GitService({
      diff: { ignore_globs: [], max_diff_bytes: 1000, context_lines: 3 },
    } as unknown as CouncilConfig);

    const error = await service
      .diff('/tmp', '1'.repeat(40), '2'.repeat(40))
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as Error).message).toBe('git diff failed: EMFILE');
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
