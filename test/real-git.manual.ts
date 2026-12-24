// Checks checkout and diff against a real pull request on GitHub, made by make-pr.sh in the
// `pr-council-test` repository. Needs the network and the App login, so `npm test` leaves it out:
//   REAL_GIT_REPO=owner/pr-council-test REAL_GIT_PR=1 NODE_OPTIONS=--experimental-vm-modules node --env-file=.env node_modules/jest/bin/jest.js --testRegex 'real-git.manual.ts$'
// The three GITHUB_APP_* variables come from .env.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parse } from 'yaml';

import { parseAndValidate } from '#src/common/validate-dto.js';
import { CouncilConfig } from '#src/config/council-config.dto.js';
import { GitService } from '#src/git/git.service.js';
import { createOctokit } from '#src/github/create-octokit.js';
import { GitHubService } from '#src/github/github.service.js';

const testTimeout = 360_000;
// Far above any real case, so no clone of the service is replaced.
const caseId = 900000099;

const required = (name: string): string => {
  const value = process.env[name];

  if (!value) {
    throw new Error(`set ${name}: see the header of test/real-git.manual.ts`);
  }

  return value;
};

/** The tips of main and of the PR. The token goes through the environment, never an argument. */
const remoteTips = (repo: string, prNumber: number, token: string) => {
  const refs = ['refs/heads/main', `refs/pull/${prNumber}/head`];
  const output = execFileSync('git', ['ls-remote', `https://github.com/${repo}.git`, ...refs], {
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
    },
    encoding: 'utf8',
  });
  const shas = new Map(
    output
      .trim()
      .split('\n')
      .map((line) => line.split('\t').toReversed() as [string, string])
  );
  const [baseSha, headSha] = refs.map((ref) => {
    const sha = shas.get(ref);

    if (!sha) {
      throw new Error(`${repo} has no ${ref}`);
    }

    return sha;
  });

  return { baseSha, headSha };
};

describe('real git', () => {
  let service: GitService;
  let directory: string;
  let result: Awaited<ReturnType<GitService['diff']>>;

  beforeAll(async () => {
    const token = await new GitHubService(createOctokit(process.env)).getToken();
    const repo = required('REAL_GIT_REPO');
    const prNumber = Number(required('REAL_GIT_PR'));
    const config = await parseAndValidate(
      CouncilConfig,
      parse(readFileSync('council.config.yaml', 'utf8'))
    );
    service = new GitService(config);
    const { baseSha, headSha } = remoteTips(repo, prNumber, token);
    directory = await service.checkout({ caseId, repo, prNumber, baseSha, headSha, token });
    result = await service.diff(directory, baseSha, headSha);
    process.stdout.write(
      `facts: ${JSON.stringify(result.facts, undefined, 2)}\n` +
        `ranges: ${JSON.stringify([...result.files])}\n` +
        `text: ${Buffer.byteLength(result.text)} bytes\n`
    );
  }, testTimeout);

  afterAll(async () => {
    if (directory) {
      await service.remove(directory);
    }
  });

  it('counts 9 files full, 5 ignored and 2 binary', () => {
    expect(result.facts.coverage).toStrictEqual({
      full: 9,
      partial: 0,
      ignored: 5,
      too_large: 0,
      binary: 2,
    });
  });

  it('gives the two changed ranges of src/cart.ts', () => {
    expect(result.files.get('src/cart.ts')).toStrictEqual([
      { startLine: 5, endLine: 10 },
      { startLine: 25, endLine: 32 },
    ]);
  });

  it('leaves out what main changed after the PR branched', () => {
    expect(result.files.has('src/shipping.ts')).toBe(false);
  });

  it('shows src/session.ts although .gitattributes marks it -diff', () => {
    expect(result.text).toContain('diff --git a/src/session.ts b/src/session.ts');
  });

  it('writes the symlink src/host-link as a plain file', () => {
    expect(lstatSync(join(directory, 'src/host-link')).isFile()).toBe(true);
  });
});
