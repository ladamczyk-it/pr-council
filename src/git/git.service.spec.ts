import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import type { CouncilConfig } from '#src/config/council-config.dto.js';
import { CouncilConfigModule } from '#src/config/council-config.module.js';

import {
  cloneFolders,
  clonesRoot,
  git,
  gitRemote,
  removeCloneFolders,
} from '../../test/helpers/gitRemote.js';
import { GitModule } from './git.module.js';
import { GitService } from './git.service.js';

const originalEnv = process.env;
const caseId = 900000001;
const token = 'ghs_specToken123';
// Shared with a running `npm run dev`, so only these ids' folders are touched.
const ownFolder = /^case-(900000001|9000000011)-/;

let remote: ReturnType<typeof gitRemote>;
let service: GitService;
let baseSha: string;
let headSha: string;

const foldersOf = (id: number): string[] => cloneFolders(new RegExp(`^case-${id}-`));

const checkout = (overrides: Partial<Parameters<GitService['checkout']>[0]> = {}) =>
  service.checkout({
    caseId,
    repo: 'acme/shop',
    prNumber: 1,
    baseSha,
    headSha,
    token,
    ...overrides,
  });

beforeEach(() => {
  removeCloneFolders(ownFolder);
  remote = gitRemote();
  baseSha = remote.commit({ 'a.txt': 'base\n' });
  remote.push(baseSha, 'refs/heads/main');
  headSha = remote.commit({ 'src/b.txt': 'head\n' });
  remote.push(headSha);
  process.env = { ...originalEnv, PATH: remote.path };
  service = new GitService({} as CouncilConfig);
});

afterEach(() => {
  process.env = originalEnv;
  remote.remove();
  removeCloneFolders(ownFolder);
});

describe('GitService', () => {
  describe('checkout', () => {
    it('returns a random folder of the case holding the head commit, detached', async () => {
      const directory = await checkout();

      expect(dirname(directory)).toBe(clonesRoot);
      expect(basename(directory)).toMatch(/^case-900000001-.{6}$/);
      expect(readFileSync(join(directory, 'a.txt'), 'utf8')).toBe('base\n');
      expect(readFileSync(join(directory, 'src/b.txt'), 'utf8')).toBe('head\n');
      expect(git(directory, 'rev-parse', 'HEAD')).toBe(headSha);
      expect(git(directory, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    });

    it('checks out a head that only refs/pull/<n>/head holds', async () => {
      const pullOnlySha = remote.commit({ 'c.txt': 'pull only\n' }, baseSha);
      remote.push(pullOnlySha, 'refs/pull/7/head');

      const directory = await checkout({ prNumber: 7, headSha: pullOnlySha });

      expect(git(directory, 'rev-parse', 'HEAD')).toBe(pullOnlySha);
    });

    it('checks out headSha when the PR ref has moved past it', async () => {
      remote.push(remote.commit({ 'c.txt': 'later\n' }, headSha));

      const directory = await checkout();

      expect(git(directory, 'rev-parse', 'HEAD')).toBe(headSha);
      expect(existsSync(join(directory, 'c.txt'))).toBe(false);
    });

    it('checks out headSha when a force push has dropped it from the PR ref', async () => {
      remote.push(remote.commit({ 'c.txt': 'rewritten\n' }, baseSha));

      const directory = await checkout();

      expect(git(directory, 'rev-parse', 'HEAD')).toBe(headSha);
    });

    it('replaces the earlier clone of the case and leaves other cases alone', async () => {
      const first = await checkout();
      const other = await checkout({ caseId: 9000000011 });

      const second = await checkout();

      expect(second).not.toBe(first);
      expect(existsSync(first)).toBe(false);
      expect(existsSync(second)).toBe(true);
      expect(existsSync(other)).toBe(true);
    });

    it('writes a symlink of the PR as a plain file holding its target', async () => {
      const linkSha = remote.commit({ escape: { linkTo: '/etc/hostname' } }, headSha);
      remote.push(linkSha);

      const directory = await checkout({ headSha: linkSha });

      expect(lstatSync(join(directory, 'escape')).isFile()).toBe(true);
      expect(readFileSync(join(directory, 'escape'), 'utf8')).toBe('/etc/hostname');
    });

    it('keeps the committed bytes of files the PR puts under converting attributes', async () => {
      remote.commit({ 'x.ident': '$Id$\n', 'x.crlf': 'one\ntwo\n', 'x.wide': 'ab\n' }, headSha);
      // Added afterwards, so that committing the files converted nothing.
      const attributesSha = remote.commit({
        '.gitattributes': '*.ident ident\n*.crlf eol=crlf\n*.wide working-tree-encoding=UTF-16LE\n',
      });
      remote.push(attributesSha);

      const directory = await checkout({ headSha: attributesSha });

      expect(readFileSync(join(directory, 'x.ident'), 'utf8')).toBe('$Id$\n');
      expect(readFileSync(join(directory, 'x.crlf'), 'utf8')).toBe('one\ntwo\n');
      expect(readFileSync(join(directory, 'x.wide'), 'utf8')).toBe('ab\n');
    });

    it('ignores the git config that GIT_CONFIG_GLOBAL of the service names', async () => {
      const configPath = join(remote.root, 'gitconfig');
      writeFileSync(configPath, '[core]\n\tautocrlf = true\n');
      process.env.GIT_CONFIG_GLOBAL = configPath;

      const directory = await checkout();

      expect(readFileSync(join(directory, 'a.txt'), 'utf8')).toBe('base\n');
    });

    it('gives no git process HOME, GITHUB_TOKEN or an inherited GIT_DIR', async () => {
      Object.assign(process.env, {
        HOME: '/nowhere',
        GITHUB_TOKEN: token,
        GIT_DIR: '/nowhere/.git',
      });

      await checkout();

      const names = remote.calls().flatMap(({ env }) => Object.keys(env));
      expect(names).toContain('PATH');
      expect(names).not.toContain('HOME');
      expect(names).not.toContain('GITHUB_TOKEN');
      expect(names).not.toContain('GIT_DIR');
    });

    it('keeps the token and its base64 form out of git arguments and the clone', async () => {
      const encoded = Buffer.from(`x-access-token:${token}`).toString('base64');

      const directory = await checkout();

      const written = readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'));
      const searched = [...remote.calls().flatMap(({ args }) => args), ...written];
      expect(searched.length).toBeGreaterThan(written.length);
      expect(searched.filter((text) => text.includes(token))).toStrictEqual([]);
      expect(searched.filter((text) => text.includes(encoded))).toStrictEqual([]);
    });

    it('gives the token only to fetch, as a header for github.com', async () => {
      const encoded = Buffer.from(`x-access-token:${token}`).toString('base64');
      const header = `AUTHORIZATION: basic ${encoded}`;
      remote.push(remote.commit({ 'c.txt': 'rewritten\n' }, baseSha));

      await checkout();

      const calls = remote.calls();
      const withToken = calls.filter(({ env }) => 'GIT_CONFIG_VALUE_0' in env);
      expect(withToken).toStrictEqual(calls.filter(({ args }) => args.includes('fetch')));
      expect(withToken).toHaveLength(2);
      for (const { env } of withToken) {
        expect(env.GIT_CONFIG_COUNT).toBe('1');
        expect(env.GIT_CONFIG_KEY_0).toBe('http.https://github.com/.extraHeader');
        expect(env.GIT_CONFIG_VALUE_0).toBe(header);
      }
    });

    const encodedToken = Buffer.from(`x-access-token:${token}`).toString('base64');

    // 790 characters after a secret leave only its last 10 inside the cut.
    it.each([
      ['well inside the last 800 characters', `${token} ${encodedToken}`, 10],
      ['with the raw token across the cut', `${encodedToken} ${token}`, 790],
      ['with the base64 form across the cut', `${token} ${encodedToken}`, 790],
    ])('scrubs a failed fetch printing %s', async (_name, secrets, tailLength) => {
      const tail = 'x'.repeat(tailLength);
      remote.failFetch(`denied ${secrets}${tail}`);

      const error = (await checkout().catch((reason: unknown) => reason)) as Error;

      expect(error).toBeInstanceOf(RetryableError);
      expect(error.message.startsWith('git fetch failed:')).toBe(true);
      expect(error.message.endsWith(tail)).toBe(true);
      for (const secret of [token, encodedToken]) {
        expect(error.message).not.toContain(secret.slice(-8));
      }
      expect(error.cause).toBeUndefined();
    });

    it('passes the hardening settings to every git call', async () => {
      // A force push makes the second fetch run too.
      remote.push(remote.commit({ 'c.txt': 'rewritten\n' }, baseSha));

      await checkout();

      const calls = remote.calls();
      expect(calls.length).toBeGreaterThan(0);
      for (const { args } of calls) {
        expect(args.filter((_argument, index) => args[index - 1] === '-c')).toStrictEqual(
          expect.arrayContaining([
            'core.symlinks=false',
            'core.hooksPath=/dev/null',
            'core.quotePath=false',
            'gc.auto=0',
            'maintenance.auto=false',
          ])
        );
      }
    });

    it.each([
      ['more than 100,000 tree entries', { size: 0, copies: 1000, folders: 101 }],
      ['more than 1 GiB of blobs', { size: 1024 ** 2, copies: 1025 }],
      [
        'more than 100,000 empty folders',
        { size: 0, copies: 1000, folders: 101, emptyFolders: true },
      ],
    ])('rejects a head with %s for good, before git checkout', async (_name, shape) => {
      const bombSha = remote.bomb(headSha, shape);
      remote.push(bombSha);
      remote.failCheckout();

      const error = await checkout({ headSha: bombSha }).catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(UnreviewableError);
      expect(error).not.toBeInstanceOf(RetryableError);
      expect((error as Error).message).toContain('too big');
      expect(remote.calls().filter(({ args }) => args.includes('checkout'))).toStrictEqual([]);
      expect(foldersOf(caseId)).toStrictEqual([]);
    });

    it('asks the remote for refs/pull/<n>/head in the first fetch', async () => {
      await checkout();

      const first = remote.calls().find(({ args }) => args.includes('fetch'));
      expect(first?.args.slice(-2)).toStrictEqual([baseSha, 'refs/pull/1/head']);
    });

    it('leaves no folder of the case behind when it fails', async () => {
      await expect(checkout({ headSha: '1'.repeat(40) })).rejects.toThrow('git fetch failed:');

      expect(foldersOf(caseId)).toStrictEqual([]);
    });

    it.each([
      ['repo without a slash', { repo: 'acme' }],
      ['repo with two slashes', { repo: 'acme/shop/x' }],
      ['repo with a .. part', { repo: '../shop' }],
      ['repo that starts an option', { repo: '--upload-pack=x/y' }],
      ['repo with a . part', { repo: 'acme/.' }],
      ['short baseSha', { baseSha: 'abc123' }],
      ['headSha that is a ref name', { headSha: 'HEAD' }],
    ])('rejects a %s for good, before git runs', async (_name, overrides) => {
      const error = await checkout(overrides).catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(RetryableError);
      expect(remote.calls()).toStrictEqual([]);
      expect(foldersOf(caseId)).toStrictEqual([]);
    });
  });
});

// These paths reach the real `rm` if the guard breaks, so none may be /tmp/pr-council or above;
// that case is in git.service.remove.spec.ts, where `rm` is mocked.
describe('remove', () => {
  it('deletes the clone', async () => {
    const directory = await checkout();

    await service.remove(directory);

    expect(existsSync(directory)).toBe(false);
  });

  it.each([
    ['a folder outside /tmp/pr-council', () => join(remote.root, 'case-outside')],
    ['a folder nested in a clone', () => join(clonesRoot, `case-${caseId}-x`, 'nested')],
  ])('keeps %s and warns', async (_name, makePath) => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const path = makePath();
    mkdirSync(join(clonesRoot, `case-${caseId}-x`), { recursive: true });
    mkdirSync(path, { recursive: true });

    await expect(service.remove(path)).resolves.toBeUndefined();

    expect(existsSync(path)).toBe(true);
    expect(existsSync(join(clonesRoot, `case-${caseId}-x`))).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('GitModule', () => {
  it('provides GitService', async () => {
    const module = await Test.createTestingModule({
      imports: [CouncilConfigModule, GitModule],
    }).compile();

    expect(module.select(GitModule).get(GitService, { strict: true })).toBeInstanceOf(GitService);
  });
});
