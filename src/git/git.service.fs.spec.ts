import type { Stats } from 'node:fs';

import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';

import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import type { CouncilConfig } from '#src/config/council-config.dto.js';

// Nothing here reaches the disk: /tmp/pr-council is shared with a running dev server.
const fs = {
  mkdir: jest.fn<() => Promise<void>>(),
  lstat: jest.fn<() => Promise<Stats>>(),
  chmod: jest.fn<(path: string, mode: number) => Promise<void>>(),
  readdir: jest.fn<() => Promise<string[]>>(),
  mkdtemp: jest.fn<() => Promise<string>>(),
  writeFile: jest.fn<() => Promise<void>>(),
  rm: jest.fn<() => Promise<void>>(),
};
const actual = await import('node:fs/promises');
jest.unstable_mockModule('node:fs/promises', () => ({ ...actual, ...fs }));
const { GitService } = await import('./git.service.js');

const service = new GitService({} as CouncilConfig);
const ownUid = process.getuid?.() ?? 0;

const rootStats = ({ isFolder = true, uid = ownUid, mode = 0o700 } = {}): Stats =>
  ({ isDirectory: () => isFolder, uid, mode: 0o040000 | mode }) as Stats;

const checkout = () =>
  service
    .checkout({
      caseId: 900000004,
      repo: 'acme/shop',
      prNumber: 1,
      baseSha: '1'.repeat(40),
      headSha: '2'.repeat(40),
      token: 'ghs_specToken123',
    })
    .catch((reason: unknown) => reason);

describe('GitService file system', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    fs.lstat.mockResolvedValue(rootStats());
    // Ends each checkout before git runs.
    fs.readdir.mockRejectedValue(new Error('EMFILE: too many open files'));
  });

  it.each([
    ['is a symlink', { isFolder: false }],
    ['belongs to another user', { uid: ownUid + 1 }],
  ])('refuses for good a /tmp/pr-council that %s', async (_name, stats) => {
    fs.lstat.mockResolvedValue(rootStats(stats));

    const error = await checkout();

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RetryableError);
    expect(error).not.toBeInstanceOf(UnreviewableError);
    expect(fs.chmod).not.toHaveBeenCalled();
    expect(fs.readdir).not.toHaveBeenCalled();
    expect(fs.mkdtemp).not.toHaveBeenCalled();
  });

  it('sets a wider mode of its own /tmp/pr-council to 0700', async () => {
    fs.lstat.mockResolvedValue(rootStats({ mode: 0o755 }));

    await checkout();

    expect(fs.chmod.mock.calls).toStrictEqual([['/tmp/pr-council', 0o700]]);
    expect(fs.readdir).toHaveBeenCalledTimes(1);
  });

  it('leaves the mode of a /tmp/pr-council that already has 0700', async () => {
    await checkout();

    expect(fs.chmod).not.toHaveBeenCalled();
    expect(fs.readdir).toHaveBeenCalledTimes(1);
  });

  it('is retryable when checkout hits a disk error', async () => {
    fs.mkdir.mockRejectedValue(new Error('ENOSPC: no space left on device'));

    const error = await checkout();

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as Error).message).toBe(
      'could not prepare the clone: ENOSPC: no space left on device'
    );
  });

  it('warns and resolves when the clone cannot be removed', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fs.rm.mockRejectedValue(new Error('EBUSY: resource busy'));

    await expect(service.remove('/tmp/pr-council/case-900000004-x')).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('keeps a child of /tmp/pr-council that is not named case-* and warns', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await expect(service.remove('/tmp/pr-council/other')).resolves.toBeUndefined();

    expect(fs.rm).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
