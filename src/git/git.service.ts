import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve as resolvePath } from 'node:path';

import { Injectable, Logger } from '@nestjs/common';

import { RetryableError } from '#src/common/retryable-error.js';
import { CouncilConfig } from '#src/config/council-config.dto.js';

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

const assertValidTarget = ({ repo, baseSha, headSha }: CheckoutTarget): void => {
  if (!repoPattern.test(repo) || repo.split('/').some((part) => part === '.' || part === '..')) {
    throw new Error(`invalid repository name: ${JSON.stringify(repo)}`);
  }

  if (!shaPattern.test(baseSha) || !shaPattern.test(headSha)) {
    throw new Error('baseSha and headSha must be 40 lowercase hex characters');
  }
};

// Only the key's URL gets the header, so no other host sees the token.
const authorization = (token: string): NodeJS.ProcessEnv => ({
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader',
  GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${encodeToken(token)}`,
});

const encodeToken = (token: string): string =>
  Buffer.from(`x-access-token:${token}`).toString('base64');

const git = (directory: string, args: string[], token?: string): Promise<string> =>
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
      { cwd: directory, env, maxBuffer: 100 * 1024 ** 2 },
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
        reject(new RetryableError(`git ${args[0]} failed: ${scrubbed.slice(-800)}`));
      }
    );
  });

@Injectable()
export class GitService {
  private readonly logger = new Logger(GitService.name);

  constructor(protected readonly config: CouncilConfig) {}

  async checkout(target: CheckoutTarget): Promise<string> {
    assertValidTarget(target);
    const { caseId, repo, prNumber, baseSha, headSha, token } = target;
    let directory: string | undefined;

    try {
      await mkdir(clonesRoot, { recursive: true, mode: 0o700 });
      // The last hyphen keeps case 1 away from case 12.
      const prefix = `case-${caseId}-`;
      const earlier = (await readdir(clonesRoot)).filter((name) => name.startsWith(prefix));
      await Promise.all(
        earlier.map((name) => rm(`${clonesRoot}/${name}`, { recursive: true, force: true }))
      );
      directory = await mkdtemp(`${clonesRoot}/${prefix}`);
      await git(directory, ['init']);
      // Outranks the PR's .gitattributes, so checkout writes the committed bytes.
      await mkdir(`${directory}/.git/info`, { recursive: true });
      await writeFile(
        `${directory}/.git/info/attributes`,
        '* !diff !text !eol !ident !filter !working-tree-encoding\n'
      );
      const clone = directory;
      const fetch = (...refs: string[]) =>
        git(
          clone,
          [
            'fetch',
            '--depth=50',
            '--no-tags',
            '--no-recurse-submodules',
            `https://github.com/${repo}.git`,
            ...refs,
          ],
          token
        );
      await fetch(baseSha, `refs/pull/${prNumber}/head`);
      // A force push can drop headSha from the PR ref.
      await git(directory, ['cat-file', '-e', headSha]).catch(() => fetch(headSha));
      await git(directory, ['checkout', '--detach', headSha]);

      return directory;
    } catch (error) {
      if (directory) {
        await this.remove(directory);
      }

      if (error instanceof RetryableError) {
        throw error;
      }

      // A full disk or too many open files usually passes, so the case is worth another try.
      throw new RetryableError(`could not prepare the clone: ${(error as Error).message}`, {
        cause: error,
      });
    }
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
