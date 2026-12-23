import { join } from 'node:path';

import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import type { CouncilConfig } from '#src/config/council-config.dto.js';

import { gitRemote, removeCloneFolders } from '../../test/helpers/gitRemote.js';
import { GitService } from './git.service.js';

const originalEnv = process.env;
const caseId = 900000003;
const ignoreGlobs = ['*-lock.json', '**/dist/**'];

let remote: ReturnType<typeof gitRemote>;

// /tmp/pr-council is shared with a running `npm run dev`, so only this case's folders are removed.
const ownFolder = new RegExp(`^case-${caseId}-`);

const serviceWith = (diff: Partial<CouncilConfig['diff']> = {}): GitService =>
  new GitService({
    diff: { ignore_globs: ignoreGlobs, max_diff_bytes: 120_000, context_lines: 3, ...diff },
  } as CouncilConfig);

/** Publishes both commits as a PR and clones it. */
const clonePullRequest = async (baseSha: string, headSha: string) => {
  remote.push(baseSha, 'refs/heads/main');
  remote.push(headSha);
  const directory = await serviceWith().checkout({
    caseId,
    repo: 'acme/shop',
    prNumber: 1,
    token: 'ghs_specToken123',
    baseSha,
    headSha,
  });

  return { directory, baseSha, headSha };
};

const diffOf = async (
  baseSha: string,
  headSha: string,
  config: Partial<CouncilConfig['diff']> = {}
) => {
  const clone = await clonePullRequest(baseSha, headSha);

  return serviceWith(config).diff(clone.directory, clone.baseSha, clone.headSha);
};

beforeEach(() => {
  removeCloneFolders(ownFolder);
  remote = gitRemote();
  process.env = { ...originalEnv, PATH: remote.path };
});

afterEach(() => {
  process.env = originalEnv;
  remote.remove();
  removeCloneFolders(ownFolder);
});

describe('GitService diff', () => {
  it('holds the change of the PR and not that of a base which has moved on', async () => {
    const start = remote.commit({ 'a.txt': 'start\n' });
    const headSha = remote.commit({ 'src/b.ts': 'from the pr\n' }, start);
    const baseSha = remote.commit({ 'c.ts': 'from the base\n' }, start);

    const { text } = await diffOf(baseSha, headSha);

    expect(text).toContain('+from the pr');
    expect(text).not.toContain('from the base');
  });

  it('shows the changes of a source file the PR marks -diff, and counts it full', async () => {
    const baseSha = remote.commit({ 'src/session.ts': 'return now >= expiresAt;\n' });
    const headSha = remote.commit(
      { '.gitattributes': 'src/session.ts -diff\n', 'src/session.ts': 'return false;\n' },
      baseSha
    );

    const { text, facts } = await diffOf(baseSha, headSha);

    expect(text).toContain('-return now >= expiresAt;\n+return false;\n');
    expect(facts.files).toContainEqual({
      path: 'src/session.ts',
      added: 1,
      deleted: 1,
      category: 'src',
      inDiff: 'full',
    });
  });

  it('leaves a lockfile in a subfolder out of the text and counts it ignored', async () => {
    const baseSha = remote.commit({ 'apps/web/package-lock.json': '{"v":1}\n' });
    const headSha = remote.commit(
      { 'apps/web/package-lock.json': '{"v":2}\n', 'src/a.ts': 'a\n' },
      baseSha
    );

    const { text, facts } = await diffOf(baseSha, headSha);

    expect(text).toContain('src/a.ts');
    expect(text).not.toContain('package-lock.json');
    expect(facts.files).toContainEqual(
      expect.objectContaining({ path: 'apps/web/package-lock.json', inDiff: 'ignored' })
    );
  });

  it('leaves an image out of the text, without a "Binary files" line, and lists it as binary', async () => {
    const baseSha = remote.commit({ 'src/a.ts': 'a\n' });
    const headSha = remote.commit(
      { 'assets/banner.gif': Buffer.from('GIF89a\0\0\u0001'), 'src/a.ts': 'b\n' },
      baseSha
    );

    const { text, facts } = await diffOf(baseSha, headSha);

    expect(text).toContain('src/a.ts');
    expect(text).not.toContain('banner.gif');
    expect(text).not.toContain('Binary files');
    expect(facts.files).toContainEqual(
      expect.objectContaining({ path: 'assets/banner.gif', inDiff: 'binary' })
    );
  });

  it('replaces a NUL that git does not count as binary with U+FFFD', async () => {
    const baseSha = remote.commit({ 'src/a.ts': 'a\n' });
    // Git looks for a NUL in the first 8000 bytes only.
    const headSha = remote.commit({ 'src/late.ts': `${'x\n'.repeat(5000)}a\0b\n` }, baseSha);

    const { text } = await diffOf(baseSha, headSha);

    expect(text).toContain('+a\uFFFDb\n');
    expect(text).not.toContain('\0');
  });

  it('shows a changed submodule pointer although .gitmodules says to ignore it', async () => {
    const [from, to] = ['1'.repeat(40), '2'.repeat(40)];
    const baseSha = remote.commit({
      '.gitmodules': '[submodule "lib"]\n\tpath = lib\n\turl = ../lib\n\tignore = all\n',
      lib: { submodule: from },
    });
    const headSha = remote.commit({ lib: { submodule: to } }, baseSha);

    const { text, facts } = await diffOf(baseSha, headSha);

    expect(text).toContain(`-Subproject commit ${from}\n+Subproject commit ${to}\n`);
    expect(facts.files).toContainEqual(expect.objectContaining({ path: 'lib', inDiff: 'full' }));
  });

  it('gives the same files for 3 and 10 context lines, and a longer text for 10', async () => {
    const lines = Array.from({ length: 40 }, (_value, index) => `line ${index + 1}`);
    const baseSha = remote.commit({ 'src/a.ts': `${lines.join('\n')}\n` });
    const headSha = remote.commit(
      { 'src/a.ts': `${lines.with(19, 'changed').join('\n')}\n` },
      baseSha
    );
    const clone = await clonePullRequest(baseSha, headSha);

    const short = await serviceWith({ context_lines: 3 }).diff(clone.directory, baseSha, headSha);
    const long = await serviceWith({ context_lines: 10 }).diff(clone.directory, baseSha, headSha);

    expect(short.files).toStrictEqual(new Map([['src/a.ts', [{ startLine: 17, endLine: 23 }]]]));
    expect(long.files).toStrictEqual(short.files);
    expect(long.text.length).toBeGreaterThan(short.text.length);
  });

  it('joins a file turned symlink, a rename and unusual names, one entry each', async () => {
    const spaced = 'src/my own file.ts';
    const quoted = 'src/new\nline "quoted".ts';
    const baseSha = remote.commit({
      'src/link.ts': 'was a file\n',
      'src/old.ts': 'one\ntwo\nthree\n',
      [spaced]: 'a\n',
      [quoted]: 'a\n',
    });
    const headSha = remote.commit(
      {
        'src/link.ts': { linkTo: '/etc/hostname' },
        'src/old.ts': null,
        'src/new.ts': 'one\ntwo\nthree\n',
        [spaced]: 'b\n',
        [quoted]: 'b\n',
      },
      baseSha
    );

    const { facts, files } = await diffOf(baseSha, headSha);

    const expected = ['src/link.ts', 'src/new.ts', spaced, quoted].toSorted();
    expect(facts.files.map(({ path }) => path).toSorted()).toStrictEqual(expected);
    expect([...files.keys()].toSorted()).toStrictEqual(expected);
    expect(facts.coverage).toStrictEqual({
      full: 4,
      partial: 0,
      ignored: 0,
      too_large: 0,
      binary: 0,
    });
  });

  it('keeps the text within max_diff_bytes and marks a partial and a too_large file', async () => {
    const lines = Array.from({ length: 100 }, (_value, index) => `line ${index + 1}`);
    const baseSha = remote.commit({ 'src/two-hunks.ts': `${lines.join('\n')}\n` });
    const headSha = remote.commit(
      {
        'src/two-hunks.ts': `${lines.with(4, 'x').with(89, 'y'.repeat(600)).join('\n')}\n`,
        'src/huge.ts': `${'z'.repeat(2000)}\n`,
      },
      baseSha
    );

    const { text, facts } = await diffOf(baseSha, headSha, { max_diff_bytes: 500 });

    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(500);
    expect(text).toContain('+x\n');
    expect(facts.files).toContainEqual(
      expect.objectContaining({ path: 'src/two-hunks.ts', inDiff: 'partial' })
    );
    expect(facts.files).toContainEqual(
      expect.objectContaining({ path: 'src/huge.ts', inDiff: 'too_large' })
    );
  });

  it('shows a file moved out of dist/ as an addition, with the counts of one', async () => {
    const content = 'one\ntwo\nthree\n';
    const baseSha = remote.commit({ 'dist/a.ts': content });
    const headSha = remote.commit({ 'dist/a.ts': null, 'src/a.ts': content }, baseSha);

    const { text, facts } = await diffOf(baseSha, headSha);

    expect(text).toContain('new file mode 100644');
    expect(text).toContain('+one\n+two\n+three\n');
    expect(facts.files).toContainEqual({
      path: 'src/a.ts',
      added: 3,
      deleted: 0,
      category: 'src',
      inDiff: 'full',
    });
  });

  it('counts the ignored file that competes with a reviewed one as the source of a rename', async () => {
    const content = 'one\ntwo\nthree\nfour\nfive\n';
    // The ignored file is the closer match, so a diff of all changes pairs the new file with it.
    const baseSha = remote.commit({
      'dist/a.ts': content,
      'src/old.ts': content.replace('five', 'other'),
    });
    const headSha = remote.commit(
      { 'dist/a.ts': null, 'src/old.ts': null, 'src/new.ts': content },
      baseSha
    );

    const { facts } = await diffOf(baseSha, headSha);

    expect(facts.files.map(({ path, inDiff }) => [path, inDiff]).toSorted()).toStrictEqual([
      ['dist/a.ts', 'ignored'],
      ['src/new.ts', 'full'],
    ]);
  });

  it('leaves the lockfile in the text when ignore_globs is empty', async () => {
    const baseSha = remote.commit({ 'package-lock.json': '{"v":1}\n' });
    const headSha = remote.commit({ 'package-lock.json': '{"v":2}\n' }, baseSha);

    const { text } = await diffOf(baseSha, headSha, { ignore_globs: [] });

    expect(text).toContain('+{"v":2}');
  });

  it('gives an empty text for a PR that changes only ignored files', async () => {
    const baseSha = remote.commit({ 'package-lock.json': '{"v":1}\n' });
    const headSha = remote.commit(
      { 'package-lock.json': '{"v":2}\n', 'dist/a.js': 'a\n' },
      baseSha
    );

    const { text } = await diffOf(baseSha, headSha);

    expect(text).toBe('');
  });
});

describe('GitService diff failures and limits', () => {
  it('rejects for good when git prints more than 100 MiB', async () => {
    const baseSha = remote.commit({ 'a.ts': 'a\n' });
    const clone = await clonePullRequest(baseSha, remote.commit({ 'a.ts': 'b\n' }, baseSha));
    remote.floodDiff();

    const error = await serviceWith()
      .diff(clone.directory, clone.baseSha, clone.headSha)
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RetryableError);
    expect(error).not.toBeInstanceOf(UnreviewableError);
    expect((error as Error).message).toMatch(/^git diff failed:/);
  });

  it.each([
    ['baseSha', 'abc123', '1'.repeat(40)],
    ['headSha', '1'.repeat(40), '--output=x'],
  ])('rejects a malformed %s for good, before git runs', async (_name, baseSha, headSha) => {
    const error = await serviceWith()
      .diff(remote.root, baseSha, headSha)
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RetryableError);
    expect(remote.calls()).toStrictEqual([]);
  });

  it('is retryable when git diff fails', async () => {
    const baseSha = remote.commit({ 'a.ts': 'a\n' });
    const clone = await clonePullRequest(baseSha, remote.commit({ 'a.ts': 'b\n' }, baseSha));
    remote.failDiff('fatal: broken');

    const error = await serviceWith()
      .diff(clone.directory, clone.baseSha, clone.headSha)
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as Error).message).toBe('git diff failed: fatal: broken');
  });

  it('asks for one time limit of 60000 ms', async () => {
    const baseSha = remote.commit({ 'a.ts': 'a\n' });
    const clone = await clonePullRequest(baseSha, remote.commit({ 'a.ts': 'b\n' }, baseSha));
    const timeout = jest.spyOn(AbortSignal, 'timeout');

    await serviceWith().diff(clone.directory, clone.baseSha, clone.headSha);

    expect(timeout.mock.calls).toStrictEqual([[60_000]]);
    timeout.mockRestore();
  });

  it('gives up on a hanging git diff when the time limit runs out, as retryable', async () => {
    const baseSha = remote.commit({ 'a.ts': 'a\n' });
    const clone = await clonePullRequest(baseSha, remote.commit({ 'a.ts': 'b\n' }, baseSha));
    remote.hangDiff();
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(500));

    const error = await serviceWith()
      .diff(clone.directory, clone.baseSha, clone.headSha)
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as Error).message).toBe('git diff failed: the time limit ran out');
    timeout.mockRestore();
  }, 15_000);

  it('names the error code when git cannot start', async () => {
    process.env.PATH = join(remote.root, 'nothing-here');

    const error = await serviceWith()
      .diff(remote.root, '1'.repeat(40), '2'.repeat(40))
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as Error).message).toBe('git diff failed: ENOENT');
  });

  it('is retryable when the spawn of git throws at once', async () => {
    // A NUL byte in the folder makes spawn throw instead of emitting an error.
    const error = await serviceWith()
      .diff(`${remote.root}\0`, '1'.repeat(40), '2'.repeat(40))
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(RetryableError);
    expect((error as Error).message).toBe('git diff failed: ERR_INVALID_ARG_VALUE');
  });

  it('gives no git process of diff the token', async () => {
    const baseSha = remote.commit({ 'a.ts': 'a\n' });
    const clone = await clonePullRequest(baseSha, remote.commit({ 'a.ts': 'b\n' }, baseSha));
    const before = remote.calls().length;

    await serviceWith().diff(clone.directory, clone.baseSha, clone.headSha);

    const calls = remote.calls().slice(before);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter(({ env }) => 'GIT_CONFIG_VALUE_0' in env)).toStrictEqual([]);
  });
});
