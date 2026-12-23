import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import { jest } from '@jest/globals';
import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import type { CouncilConfig } from '#src/config/council-config.dto.js';

import { cloneFolders, git, gitRemote, removeCloneFolders } from '../../test/helpers/gitRemote.js';
import { GitService } from './git.service.js';

const originalEnv = process.env;
const caseId = 900000002;

let remote: ReturnType<typeof gitRemote>;
let service: GitService;

// /tmp/pr-council is shared with a running `npm run dev`, so only this case's folders are removed.
const ownFolder = new RegExp(`^case-${caseId}-`);

const publish = (baseSha: string, headSha: string) => {
  remote.push(baseSha, 'refs/heads/main');
  remote.push(headSha);

  return { baseSha, headSha };
};

const fetches = () => remote.calls().filter(({ args }) => args.includes('fetch'));

const deepenFetches = () =>
  fetches().filter(({ args }) => args.some((argument) => argument.startsWith('--deepen')));

const checkout = (shas: { baseSha: string; headSha: string }) =>
  service.checkout({ caseId, repo: 'acme/shop', prNumber: 1, token: 'ghs_specToken123', ...shas });

// Signal 0 only asks whether the process is there.
const isAlive = (id: number): boolean => {
  try {
    return process.kill(id, 0);
  } catch {
    return false;
  }
};

/** Polls, because a killed process is reaped a moment later. */
const eventually = async (check: () => boolean): Promise<boolean> => {
  for (let attempt = 0; attempt < 100 && !check(); attempt += 1) {
    await setTimeout(20);
  }

  return check();
};

describe('GitService checkout merge base', () => {
  beforeEach(() => {
    removeCloneFolders(ownFolder);
    remote = gitRemote();
    process.env = { ...originalEnv, PATH: remote.path };
    service = new GitService({} as CouncilConfig);
  });

  afterEach(() => {
    // Only the process this spec's own shim started.
    const child = remote.childId();
    if (child && isAlive(child)) {
      process.kill(child, 'SIGKILL');
    }

    process.env = originalEnv;
    remote.remove();
    removeCloneFolders(ownFolder);
  });

  it('finds the commit the PR started from when the base has moved on by 60 commits', async () => {
    const start = remote.chain(1);
    const shas = publish(remote.chain(60, start), remote.chain(1, start));

    const directory = await checkout(shas);

    expect(git(directory, 'merge-base', shas.baseSha, shas.headSha)).toBe(start);
  });

  it('finds the newer merge base that a depth of 50 hides behind an older one', async () => {
    const old = remote.chain(1);
    const fifth = remote.chain(5, old);
    const base = remote.chain(1, fifth);
    const longBranch = remote.chain(60, fifth);
    const shortBranch = remote.chain(1, old);
    const shas = publish(base, remote.chain(1, longBranch, shortBranch));

    const directory = await checkout(shas);

    expect(git(directory, 'merge-base', shas.baseSha, shas.headSha)).toBe(fifth);
  });

  it('does not deepen for a merge base proven at depth 50', async () => {
    // Longer than 50, so the clone stays shallow below the merge base.
    const start = remote.chain(60);
    const shas = publish(remote.chain(1, start), remote.chain(1, start));

    const directory = await checkout(shas);

    expect(existsSync(join(directory, '.git/shallow'))).toBe(true);
    expect(deepenFetches()).toStrictEqual([]);
  });

  it('deepens by 200, 1000, then 5000 and fails for good when that is not enough', async () => {
    const start = remote.chain(1);
    // Past the 6250 commits that all the fetches reach together.
    const shas = publish(remote.chain(6500, start), remote.chain(1, start));

    const error = await checkout(shas).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(UnreviewableError);
    expect(error).not.toBeInstanceOf(RetryableError);
    expect(deepenFetches().map(({ args }) => args.slice(args.indexOf('fetch') + 1))).toStrictEqual(
      ['--deepen=200', '--deepen=1000', '--deepen=5000'].map((deepen) => [
        deepen,
        '--no-tags',
        '--no-recurse-submodules',
        'https://github.com/acme/shop.git',
        shas.baseSha,
        shas.headSha,
      ])
    );
    const header = `AUTHORIZATION: basic ${Buffer.from('x-access-token:ghs_specToken123').toString('base64')}`;
    expect(deepenFetches().map(({ env }) => env.GIT_CONFIG_VALUE_0)).toStrictEqual([
      header,
      header,
      header,
    ]);
    expect(cloneFolders(ownFolder)).toStrictEqual([]);
  });

  it('fails for good, without deepening, when complete histories share no commit', async () => {
    const shas = publish(remote.chain(1), remote.chain(1));

    const error = await checkout(shas).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(UnreviewableError);
    expect(error).not.toBeInstanceOf(RetryableError);
    expect(fetches().length).toBeGreaterThan(0);
    expect(deepenFetches()).toStrictEqual([]);
  });

  it('is retryable when git merge-base exits with 128', async () => {
    const start = remote.chain(1);
    const shas = publish(start, remote.chain(1, start));
    remote.failMergeBase();

    const error = await checkout(shas).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as Error).message).toContain('git merge-base failed: fatal: broken');
  });

  it('runs every fetch before git checkout', async () => {
    const start = remote.chain(1);
    const shas = publish(remote.chain(60, start), remote.chain(1, start));

    await checkout(shas);

    const commands = remote
      .calls()
      .flatMap(({ args }) => args.filter((argument) => ['fetch', 'checkout'].includes(argument)));
    expect(commands).toStrictEqual(['fetch', 'fetch', 'checkout']);
  });

  it('asks for one time limit of 300000 ms', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    const start = remote.chain(1);
    const shas = publish(start, remote.chain(1, start));

    await checkout(shas);

    expect(timeout.mock.calls).toStrictEqual([[300_000]]);
    timeout.mockRestore();
  });

  it('gives up on a hanging fetch when the time limit runs out, leaving no folder', async () => {
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    // Long enough for git init, far shorter than the 30 s the fetch hangs.
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(1000));
    const start = remote.chain(1);
    const shas = publish(start, remote.chain(1, start));
    remote.hangFetch();

    const error = await checkout(shas).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as Error).message).toBe('git fetch failed: the time limit ran out');
    expect(fetches()).toHaveLength(1);
    expect(cloneFolders(ownFolder)).toStrictEqual([]);
    timeout.mockRestore();
  }, 15_000);

  it('kills the child that git started when the time limit runs out', async () => {
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(1000));
    const start = remote.chain(1);
    const shas = publish(start, remote.chain(1, start));
    remote.hangFetchInChild();

    await expect(checkout(shas)).rejects.toThrow('git fetch failed: the time limit ran out');

    const child = remote.childId() as number;
    expect(child).toBeGreaterThan(0);
    await expect(eventually(() => !isAlive(child))).resolves.toBe(true);
    timeout.mockRestore();
  }, 15_000);

  it('kills running git and its child when the service stops', async () => {
    const start = remote.chain(1);
    const shas = publish(start, remote.chain(1, start));
    remote.hangFetchInChild();
    const failure = checkout(shas).catch((reason: unknown) => reason);
    await expect(eventually(() => remote.childId() !== undefined)).resolves.toBe(true);

    service.onModuleDestroy();

    await expect(failure).resolves.toBeInstanceOf(RetryableError);
    await expect(eventually(() => !isAlive(remote.childId() as number))).resolves.toBe(true);
  }, 15_000);
});
