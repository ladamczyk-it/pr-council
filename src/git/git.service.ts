import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve as resolvePath } from 'node:path';
import type { Readable } from 'node:stream';

import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';

import { superviseProcessGroup } from '#src/common/process-group.js';
import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import { CouncilConfig } from '#src/config/council-config.dto.js';

import { type DiffFiles, parseDiff, splitDiff } from './diff-lines.js';
import { fitDiff } from './fit-diff.js';
import { buildPreflightFacts, parseNumstat, type PreflightFacts } from './preflight-facts.js';

interface CheckoutTarget {
  caseId: number;
  repo: string; // "owner/name"
  prNumber: number;
  baseSha: string;
  headSha: string;
  token: string;
}

const clonesRoot = '/tmp/pr-council';
// shortcut: fixed limits on what a checkout expands; make them config when a real repository hits one.
const maximumTreeEntries = 100_000;
const maximumTreeBytes = 1024 ** 3;
const shaPattern = /^[0-9a-f]{40}$/;
const repoPattern = /^[\w.-]+\/[\w.-]+$/;
const gitSettings = [
  'core.symlinks=false',
  'core.hooksPath=/dev/null',
  'core.quotePath=false',
  // These two stop a background process from racing the folder's removal.
  'gc.auto=0',
  'maintenance.auto=false',
].flatMap((setting) => ['-c', setting]);

class GitFailure extends RetryableError {
  constructor(
    message: string,
    readonly exitCode: unknown
  ) {
    super(message);
  }
}

// Not retryable: trying again would give the same answer.
class PermanentError extends Error {}

const assertValidShas = (baseSha: string, headSha: string): void => {
  if (!shaPattern.test(baseSha) || !shaPattern.test(headSha)) {
    throw new Error('baseSha and headSha must be 40 lowercase hex characters');
  }
};

const assertValidTarget = ({ repo, baseSha, headSha }: CheckoutTarget): void => {
  if (!repoPattern.test(repo) || repo.split('/').some((part) => part === '.' || part === '..')) {
    throw new Error(`invalid repository name: ${JSON.stringify(repo)}`);
  }

  assertValidShas(baseSha, headSha);
};

// Only the key's URL gets the header, so no other host sees the token.
const authorization = (token: string): NodeJS.ProcessEnv => ({
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader',
  GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${encodeToken(token)}`,
});

const encodeToken = (token: string): string =>
  Buffer.from(`x-access-token:${token}`).toString('base64');

const outputByteLimit = 100 * 1024 ** 2;
const overflowCode = 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
/** One per running git process, so that a stopping service leaves none behind. */
const runningStops = new Set<() => void>();

const startGit = (directory: string, args: string[], token?: string) =>
  spawn('git', [...gitSettings, ...args], {
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      ...(token !== undefined && authorization(token)),
    },
    // git leads its own process group, so a signal reaches its helpers too.
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

// Runs git as run-cli.ts runs a CLI: nothing it started outlives it.
const git = (
  directory: string,
  args: string[],
  signal: AbortSignal,
  token?: string
): Promise<string> =>
  new Promise((resolve, reject) => {
    // No cause and no Node message: both hold the unscrubbed text.
    const fail = (reason: string, code?: unknown): void => {
      const message = `git ${args[0]} failed: ${signal.aborted ? 'the time limit ran out' : reason}`;
      // Output over the limit is not retryable: the same commits would print it again.
      reject(code === overflowCode ? new PermanentError(message) : new GitFailure(message, code));
    };

    if (signal.aborted) {
      fail('');
      return;
    }

    let child: ReturnType<typeof startGit>;
    try {
      child = startGit(directory, args, token);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      fail(String(code), code);
      return;
    }

    // Out of file handles there is no pid, no stream and no 'close': 'error' is all that comes.
    child.on('error', ({ code }: NodeJS.ErrnoException) => fail(String(code), code));
    if (child.pid === undefined) {
      return;
    }

    const stop = superviseProcessGroup(child);
    let overflowed = false;

    const collect = (stream: Readable): Buffer[] => {
      const chunks: Buffer[] = [];
      let byteCount = 0;
      stream.on('data', (chunk: Buffer) => {
        byteCount += chunk.length;

        if (byteCount > outputByteLimit) {
          overflowed = true;
          stop();
        } else {
          chunks.push(chunk);
        }
      });

      return chunks;
    };
    const stdout = collect(child.stdout);
    const stderr = collect(child.stderr);

    signal.addEventListener('abort', stop, { once: true });
    runningStops.add(stop);
    child.on('close', (exitCode, killedBy) => {
      signal.removeEventListener('abort', stop);
      runningStops.delete(stop);

      if (exitCode === 0 && !overflowed) {
        resolve(Buffer.concat(stdout).toString());
        return;
      }

      if (overflowed) {
        fail(overflowCode, overflowCode);
        return;
      }

      // Scrubbed before the cut, which could otherwise leave half a token.
      const printed = Buffer.concat(stderr).toString();
      const scrubbed = token
        ? printed.replaceAll(token, '***').replaceAll(encodeToken(token), '***')
        : printed;
      // git prints nothing when it is killed.
      fail(scrubbed.slice(-800) || String(killedBy ?? exitCode), exitCode);
    });
  });

// In a shallow clone `merge-base` can answer a commit that is too old. The answer holds when the
// history was cut at none of the commits between it and the two sides.
const isMergeBaseProven = async (
  directory: string,
  baseSha: string,
  headSha: string,
  signal: AbortSignal
): Promise<boolean> => {
  const mergeBase = await git(directory, ['merge-base', baseSha, headSha], signal).catch(
    (error: unknown) => {
      if (error instanceof GitFailure && error.exitCode === 1) {
        return;
      }

      throw error;
    }
  );
  // Git removes the file once the history is complete.
  const shallow = existsSync(`${directory}/.git/shallow`)
    ? await readFile(`${directory}/.git/shallow`, 'utf8')
    : undefined;

  if (shallow === undefined) {
    if (!mergeBase) {
      throw new UnreviewableError(`${baseSha} and ${headSha} share no history`);
    }

    return true;
  }

  if (!mergeBase) {
    return false;
  }

  const newer = await git(
    directory,
    ['rev-list', baseSha, headSha, `^${mergeBase.trim()}`],
    signal
  );
  const cutAt = new Set(shallow.trim().split('\n'));

  return !newer.split('\n').some((commit) => cutAt.has(commit));
};

const assertTreeFits = async (
  directory: string,
  headSha: string,
  signal: AbortSignal
): Promise<void> => {
  const listing = await git(directory, ['ls-tree', '-r', '-t', '-l', '-z', headSha], signal);
  const entries = listing.split('\0').filter(Boolean);
  // `<mode> <type> <sha> <size>\t<path>`; a folder or a submodule has `-` for a size.
  const bytes = entries.reduce((sum, entry) => {
    const [, , , size] = entry.slice(0, entry.indexOf('\t')).split(/ +/);

    return sum + (Number(size) || 0);
  }, 0);

  if (entries.length > maximumTreeEntries || bytes > maximumTreeBytes) {
    throw new UnreviewableError(`the tree of ${headSha} is too big to check out`);
  }
};

// The recursive mkdir takes an existing folder as it is, whoever made it.
const secureClonesRoot = async (): Promise<void> => {
  await mkdir(clonesRoot, { recursive: true, mode: 0o700 });
  const root = await lstat(clonesRoot);

  if (!root.isDirectory() || root.uid !== process.getuid?.()) {
    throw new PermanentError(`${clonesRoot} is not a folder of this user`);
  }

  if ((root.mode & 0o777) !== 0o700) {
    await chmod(clonesRoot, 0o700);
  }
};

@Injectable()
export class GitService implements OnModuleDestroy {
  private readonly logger = new Logger(GitService.name);

  constructor(private readonly config: CouncilConfig) {}

  // git has its own process group, so the signal that stops the service does not reach it.
  onModuleDestroy(): void {
    runningStops.forEach((stop) => stop());
  }

  async checkout(target: CheckoutTarget): Promise<string> {
    assertValidTarget(target);
    const { caseId, repo, prNumber, baseSha, headSha, token } = target;
    let directory: string | undefined;
    // One limit for all the git steps together.
    const signal = AbortSignal.timeout(300_000);

    try {
      await secureClonesRoot();
      // The last hyphen keeps case 1 away from case 12.
      const prefix = `case-${caseId}-`;
      const earlier = (await readdir(clonesRoot)).filter((name) => name.startsWith(prefix));
      await Promise.all(
        earlier.map((name) => rm(`${clonesRoot}/${name}`, { recursive: true, force: true }))
      );
      directory = await mkdtemp(`${clonesRoot}/${prefix}`);
      await git(directory, ['init'], signal);
      // Outranks the PR's .gitattributes, so checkout writes the committed bytes.
      await mkdir(`${directory}/.git/info`, { recursive: true });
      await writeFile(
        `${directory}/.git/info/attributes`,
        '* !diff !text !eol !ident !filter !working-tree-encoding\n'
      );
      const clone = directory;
      const fetch = (depth: string, ...refs: string[]) =>
        git(
          clone,
          [
            'fetch',
            depth,
            '--no-tags',
            '--no-recurse-submodules',
            `https://github.com/${repo}.git`,
            ...refs,
          ],
          signal,
          token
        );
      await fetch('--depth=50', baseSha, `refs/pull/${prNumber}/head`);
      // A force push can drop headSha from the PR ref.
      await git(directory, ['cat-file', '-e', headSha], signal).catch(() =>
        fetch('--depth=50', headSha)
      );
      const deepenings = [200, 1000, 5000];
      while (!(await isMergeBaseProven(directory, baseSha, headSha, signal))) {
        const commits = deepenings.shift();
        if (!commits) {
          throw new UnreviewableError(`no proven merge base of ${baseSha} and ${headSha}`);
        }

        await fetch(`--deepen=${commits}`, baseSha, headSha);
      }
      await assertTreeFits(directory, headSha, signal);
      await git(directory, ['checkout', '--detach', headSha], signal);

      return directory;
    } catch (error) {
      if (directory) {
        await this.remove(directory);
      }

      if (
        error instanceof RetryableError ||
        error instanceof PermanentError ||
        error instanceof UnreviewableError
      ) {
        throw error;
      }

      // A full disk or too many open files usually passes, so the case is worth another try.
      throw new RetryableError(`could not prepare the clone: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }

  async diff(
    directory: string,
    baseSha: string,
    headSha: string
  ): Promise<{ text: string; facts: PreflightFacts; files: DiffFiles }> {
    assertValidShas(baseSha, headSha);
    // One limit for all the git steps together.
    const signal = AbortSignal.timeout(60_000);
    const {
      ignore_globs: ignoreGlobs,
      max_diff_bytes: byteLimit,
      context_lines: contextLines,
    } = this.config.diff;
    // A glob without a folder means that file name in any folder.
    const exclusions = ignoreGlobs.map(
      (glob) => `:(exclude,glob)${glob.includes('/') ? '' : '**/'}${glob}`
    );
    const run = (args: string[], pathspecs: string[] = exclusions) =>
      git(
        directory,
        [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--ignore-submodules=none',
          ...args,
          `${baseSha}...${headSha}`,
          '--',
          ...pathspecs,
        ],
        signal
      );
    const changes = async (renames: string, pathspecs?: string[]) =>
      parseNumstat(await run([renames, '--numstat', '-z'], pathspecs));
    // Without rename detection: with it, the two lists can pair a new file with different sources.
    const allChanges = await changes('--no-renames', []);
    const unignored = new Set((await changes('--no-renames')).map(({ path }) => path));
    const ignoredChanges = allChanges.filter(({ path }) => !unignored.has(path));
    const reviewedChanges = await changes('--find-renames');
    const binary = new Set(
      reviewedChanges.filter(({ added }) => added === null).map(({ path }) => path)
    );
    // Before the split and the fit: one NUL byte becomes three.
    const prompt = (await run(['--find-renames', `-U${contextLines}`])).replaceAll('\0', '\uFFFD');
    const readable = splitDiff(prompt).filter(({ path }) => !binary.has(path));
    const { text, fits } = fitDiff(readable, byteLimit);
    const facts = buildPreflightFacts({ allChanges: ignoredChanges, reviewedChanges, fits });

    // Always 3, so the lines a comment can point at do not change with the setting.
    const files = parseDiff(await run(['--find-renames', '-U3']));

    return { text, facts, files };
  }

  async remove(directory: string): Promise<void> {
    const path = resolvePath(directory);

    if (dirname(path) !== clonesRoot || !basename(path).startsWith('case-')) {
      this.logger.warn(`not removing ${JSON.stringify(directory)}: it is not a clone`);
      return;
    }

    try {
      await rm(path, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      this.logger.warn(`could not remove ${path}: ${(error as Error).message}`);
    }
  }
}
