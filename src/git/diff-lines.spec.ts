import { canAnchor, parseDiff, splitDiff } from './diff-lines.js';

const lines = (...rows: string[]): string => rows.map((row) => `${row}\n`).join('');

const section = (path: string, ...rest: string[]): string =>
  lines(`diff --git a/${path} b/${path}`, ...rest);

const modified = (path: string, ...hunks: string[]): string =>
  section(path, 'index 1111111..2222222 100644', `--- a/${path}`, `+++ b/${path}`, ...hunks);

describe('parseDiff', () => {
  it('gives two ranges for a file with two hunks', () => {
    const diff = modified(
      'src/a.ts',
      '@@ -1,3 +1,4 @@',
      ' a',
      '+b',
      ' c',
      ' d',
      '@@ -10,3 +11,2 @@ function x() {',
      ' e',
      '-f',
      ' g'
    );

    expect(parseDiff(diff).get('src/a.ts')).toStrictEqual([
      { startLine: 1, endLine: 4 },
      { startLine: 11, endLine: 12 },
    ]);
  });

  it('reads a hunk header without counts as one line', () => {
    const diff = modified('a', '@@ -1 +1 @@', '-x', '+y');

    expect(parseDiff(diff).get('a')).toStrictEqual([{ startLine: 1, endLine: 1 }]);
  });

  it('gives a new file one range starting at 1', () => {
    const diff = section(
      'n.ts',
      'new file mode 100644',
      'index 0000000..2222222',
      '--- /dev/null',
      '+++ b/n.ts',
      '@@ -0,0 +1,2 @@',
      '+a',
      '+b'
    );

    expect(parseDiff(diff).get('n.ts')).toStrictEqual([{ startLine: 1, endLine: 2 }]);
  });

  it('lists a deleted file with no ranges', () => {
    const diff = section(
      'd.ts',
      'deleted file mode 100644',
      'index 2222222..0000000',
      '--- a/d.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-a',
      '-b'
    );

    expect([...parseDiff(diff)]).toStrictEqual([['d.ts', []]]);
  });

  it('lists a rename with an edit under its new path only', () => {
    const diff = lines(
      'diff --git a/old.ts b/new.ts',
      'similarity index 90%',
      'rename from old.ts',
      'rename to new.ts',
      '--- a/old.ts',
      '+++ b/new.ts',
      '@@ -1 +1 @@',
      '-a',
      '+b'
    );

    expect([...parseDiff(diff).keys()]).toStrictEqual(['new.ts']);
  });

  it('lists sections without hunks as keys with no ranges', () => {
    const diff =
      lines(
        'diff --git a/from.ts b/to.ts',
        'similarity index 100%',
        'rename from from.ts',
        'rename to to.ts'
      ) +
      section('mode.sh', 'old mode 100644', 'new mode 100755') +
      section('empty', 'new file mode 100644', 'index 0000000..e69de29') +
      section('i.png', 'index 1111111..2222222 100644', 'Binary files a/i.png and b/i.png differ');

    expect([...parseDiff(diff)]).toStrictEqual([
      ['to.ts', []],
      ['mode.sh', []],
      ['empty', []],
      ['i.png', []],
    ]);
  });

  it('reads a path with spaces without the trailing TAB', () => {
    const diff =
      section('my file.ts', '--- a/my file.ts\t', '+++ b/my file.ts\t', '@@ -1 +1 @@', '-a', '+b') +
      section('x b/y.ts', '--- a/x b/y.ts\t', '+++ b/x b/y.ts\t', '@@ -1 +1 @@', '-a', '+b');

    expect([...parseDiff(diff).keys()]).toStrictEqual(['my file.ts', 'x b/y.ts']);
  });

  it('unquotes a quoted path', () => {
    const quoted = String.raw`q\"u\\to\tte\nx\303\251`;
    const diff =
      lines(`diff --git "a/${quoted}" "b/${quoted}"`, 'old mode 100644', 'new mode 100755') +
      lines(
        'diff --git a/plain "b/ta\\tb"',
        'similarity index 100%',
        'rename from plain',
        'rename to "ta\\tb"'
      );

    expect([...parseDiff(diff).keys()]).toStrictEqual(['q"u\\to\tte\nxé', 'ta\tb']);
  });

  it('keeps added lines that look like headers as content of their hunk', () => {
    const diff = modified(
      'a',
      '@@ -1 +1,4 @@',
      ' a',
      '+++ x',
      '+@@ -1 +1 @@',
      '+diff --git a/x b/x'
    );

    expect([...parseDiff(diff)]).toStrictEqual([['a', [{ startLine: 1, endLine: 4 }]]]);
    expect(splitDiff(diff)[0].chunks).toStrictEqual([diff]);
  });

  it('changes no range for a missing newline marker', () => {
    const marker = '\\ No newline at end of file';
    const diff = modified('a', '@@ -1 +1 @@', '-x', marker, '+y', marker);

    expect(parseDiff(diff).get('a')).toStrictEqual([{ startLine: 1, endLine: 1 }]);
  });

  it('treats __proto__ as a normal file name', () => {
    const diff = modified('__proto__', '@@ -1 +1 @@', '-x', '+y');

    expect(parseDiff(diff).get('__proto__')).toStrictEqual([{ startLine: 1, endLine: 1 }]);
  });

  it('joins the deletion and creation of a file turned symlink into one file', () => {
    const deletion = section(
      'l',
      'deleted file mode 100644',
      '--- a/l',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-text'
    );
    const creation = section(
      'l',
      'new file mode 120000',
      '--- /dev/null',
      '+++ b/l',
      '@@ -0,0 +1 @@',
      '+target'
    );

    expect(splitDiff(deletion + creation)).toStrictEqual([
      { path: 'l', chunks: [deletion, creation], ranges: [{ startLine: 1, endLine: 1 }] },
    ]);
  });

  it('gives the input back when every chunk is joined', () => {
    const header = lines('diff --git a/a b/a', '--- a/a', '+++ b/a');
    const first = lines('@@ -1 +1 @@', '-x', '+y');
    const second = lines('@@ -9 +9 @@', '-x', '+y');
    const rest = section('m', 'old mode 100644', 'new mode 100755');
    const files = splitDiff(header + first + second + rest);

    expect(files.map(({ chunks }) => chunks)).toStrictEqual([[header + first, second], [rest]]);
    expect(files.flatMap(({ chunks }) => chunks).join('')).toBe(header + first + second + rest);
  });
});

// new side: 5-7 and 20-21
const anchorable = parseDiff(
  modified('a', '@@ -5,2 +5,3 @@', ' a', '+b', ' c', '@@ -19,2 +20,2 @@', ' d', ' e')
);

describe('canAnchor', () => {
  it('accepts both ends in one hunk, context lines included', () => {
    expect(canAnchor(anchorable, 'a', 5, 7)).toBe(true);
    expect(canAnchor(anchorable, 'a', 6, 6)).toBe(true);
    expect(canAnchor(anchorable, 'a', 20, 21)).toBe(true);
  });

  it('refuses one line before and one line after a hunk', () => {
    expect(canAnchor(anchorable, 'a', 4, 5)).toBe(false);
    expect(canAnchor(anchorable, 'a', 7, 8)).toBe(false);
  });

  it('refuses lines in two hunks, reversed lines and an unknown path', () => {
    expect(canAnchor(anchorable, 'a', 7, 20)).toBe(false);
    expect(canAnchor(anchorable, 'a', 7, 5)).toBe(false);
    expect(canAnchor(anchorable, 'b', 5, 5)).toBe(false);
  });
});

describe('splitDiff', () => {
  it('gives no files for an empty diff', () => {
    expect(splitDiff('')).toStrictEqual([]);
    expect([...parseDiff('')]).toStrictEqual([]);
  });

  it('breaks lines at newlines only', () => {
    const diff = modified('a', '@@ -1 +1 @@', '+x\rdiff --git a/y b/y\u2028@@ -1 +9 @@');

    expect(splitDiff(diff)).toStrictEqual([
      { path: 'a', chunks: [diff], ranges: [{ startLine: 1, endLine: 1 }] },
    ]);
  });
});
