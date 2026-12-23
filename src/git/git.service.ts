import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve as resolvePath } from 'node:path';

import { Injectable, Logger } from '@nestjs/common';

import { RetryableError } from '#src/common/retryable-error.js';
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

// Not retryable: the same commits would give the same answer.
class NoMergeBaseError extends Error {}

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

const git = (
  directory: string,
  args: string[],
  signal: AbortSignal,
  token?: string
): Promise<string> =>
  new Promise((resolve, reject) => {
    const env = {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      ...(token !== undefined && authorization(token)),
    };
    execFile(
      'git',
      [...gitSettings, ...args],
      { cwd: directory, env, maxBuffer: 100 * 1024 ** 2, signal },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
          return;
        }

        // Scrubbed before the cut, which could otherwise leave half a token. No cause and no
        // Node message: both hold the unscrubbed text.
        const scrubbed = token
          ? stderr.replaceAll(token, '***').replaceAll(encodeToken(token), '***')
          : stderr;
        const reason = signal.aborted ? 'the time limit ran out' : scrubbed.slice(-800);
        const message = `git ${args[0]} failed: ${reason}`;
        // Output over maxBuffer is not retryable: the same commits would print it again.
        reject(
          error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
            ? new Error(message)
            : new GitFailure(message, error.code)
        );
      }
    );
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
      throw new NoMergeBaseError(`${baseSha} and ${headSha} share no history`);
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

@Injectable()
export class GitService {
  private readonly logger = new Logger(GitService.name);

  constructor(protected readonly config: CouncilConfig) {}

  async checkout(target: CheckoutTarget): Promise<string> {
    assertValidTarget(target);
    const { caseId, repo, prNumber, baseSha, headSha, token } = target;
    let directory: string | undefined;
    // One limit for all the git steps together.
    const signal = AbortSignal.timeout(300_000);

    try {
      await mkdir(clonesRoot, { recursive: true, mode: 0o700 });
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
          throw new NoMergeBaseError(`no proven merge base of ${baseSha} and ${headSha}`);
        }

        await fetch(`--deepen=${commits}`, baseSha, headSha);
      }
      await git(directory, ['checkout', '--detach', headSha], signal);

      return directory;
    } catch (error) {
      if (directory) {
        await this.remove(directory);
      }

      if (error instanceof RetryableError || error instanceof NoMergeBaseError) {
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
          '--find-renames',
          ...args,
          `${baseSha}...${headSha}`,
          '--',
          ...pathspecs,
        ],
        signal
      );
    const allChanges = parseNumstat(await run(['--numstat', '-z'], []));
    const reviewedChanges = parseNumstat(await run(['--numstat', '-z']));
    const binary = new Set(
      reviewedChanges.filter(({ added }) => added === null).map(({ path }) => path)
    );
    // Before the split and the fit: one NUL byte becomes three.
    const prompt = (await run([`-U${contextLines}`])).replaceAll('\0', '\uFFFD');
    const readable = splitDiff(prompt).filter(({ path }) => !binary.has(path));
    const { text, fits } = fitDiff(readable, byteLimit);
    const facts = buildPreflightFacts({ allChanges, reviewedChanges, fits });

    // Always 3, so the lines a comment can point at do not change with the setting.
    const files = parseDiff(await run(['-U3']));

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
