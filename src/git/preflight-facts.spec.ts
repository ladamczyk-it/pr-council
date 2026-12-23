import { buildPreflightFacts, categorize, parseNumstat } from './preflight-facts.js';

describe('parseNumstat', () => {
  it('reads a normal file, a binary file and a rename', () => {
    const output = '3\t1\tsrc/a.ts\0-\t-\tlogo.png\x002\t0\t\0src/old.ts\0src/new.ts\0';

    expect(parseNumstat(output)).toStrictEqual([
      { path: 'src/a.ts', added: 3, deleted: 1 },
      { path: 'logo.png', added: null, deleted: null },
      { path: 'src/new.ts', added: 2, deleted: 0 },
    ]);
  });

  it('keeps a TAB, a newline and a quote in a file name', () => {
    expect(parseNumstat('1\t0\ta\tb\nc"d.ts\0')).toStrictEqual([
      { path: 'a\tb\nc"d.ts', added: 1, deleted: 0 },
    ]);
  });

  it('is empty for empty output', () => {
    expect(parseNumstat('')).toStrictEqual([]);
  });
});

describe('categorize', () => {
  it.each([
    ['web/dist/a.js', 'generated'],
    ['web/build/a.js', 'generated'],
    ['web/coverage/a.js', 'generated'],
    ['src/generated/a.ts', 'generated'],
    ['public/app.min.js', 'generated'],
    ['src/a.snap', 'generated'],
    ['public/app.js.map', 'generated'],
    ['yarn.lock', 'generated'],
    ['web/package-lock.json', 'generated'],
    ['pnpm-lock.yaml', 'generated'],
    ['npm-shrinkwrap.json', 'generated'],
    ['go.sum', 'generated'],
    ['pkg/test/a.ts', 'test'],
    ['pkg/tests/a.ts', 'test'],
    ['src/__tests__/a.ts', 'test'],
    ['e2e/a.ts', 'test'],
    ['src/a.spec.ts', 'test'],
    ['src/a.test.ts', 'test'],
    ['pkg/docs/a.ts', 'docs'],
    ['README.md', 'docs'],
    ['site/page.mdx', 'docs'],
    ['notes.txt', 'docs'],
    ['LICENSE-MIT', 'docs'],
    ['.husky/pre-commit', 'config'],
    ['src/.env', 'config'],
    ['tsconfig.json', 'config'],
    ['ci.yml', 'config'],
    ['deploy.yaml', 'config'],
    ['Cargo.toml', 'config'],
    ['setup.ini', 'config'],
    ['jest.config.js', 'config'],
    ['Dockerfile.dev', 'config'],
    ['src/a.ts', 'src'],
  ])('puts %s in %s', (path, category) => {
    expect(categorize(path)).toBe(category);
  });
});

describe('categorize precedence', () => {
  it.each([
    ['test/__snapshots__/a.snap', 'generated'],
    ['dist/config.json', 'generated'],
    ['docs/a.spec.ts', 'test'],
    ['.github/README.md', 'docs'],
    ['src/a.config.ts', 'config'],
    ['src/contest/a.ts', 'src'],
  ])('puts %s in %s', (path, category) => {
    expect(categorize(path)).toBe(category);
  });
});

describe('buildPreflightFacts', () => {
  it('marks a file only in allChanges as ignored, also when it is binary', () => {
    const facts = buildPreflightFacts({
      allChanges: [
        { path: 'yarn.lock', added: 2, deleted: 1 },
        { path: 'logo.png', added: null, deleted: null },
      ],
      reviewedChanges: [],
      fits: new Map(),
    });

    expect(facts.files.map((file) => [file.path, file.inDiff])).toStrictEqual([
      ['yarn.lock', 'ignored'],
      ['logo.png', 'ignored'],
    ]);
  });

  it('marks a reviewed file with null counts as binary', () => {
    const logo = { path: 'logo.png', added: null, deleted: null };
    const facts = buildPreflightFacts({
      allChanges: [logo],
      reviewedChanges: [logo],
      fits: new Map([['logo.png', 'full']]),
    });

    expect(facts.files[0]?.inDiff).toBe('binary');
  });

  it('takes the value of other reviewed files from fits', () => {
    const changes = [
      { path: 'a.ts', added: 3, deleted: 0 },
      { path: 'b.ts', added: 2, deleted: 0 },
      { path: 'c.ts', added: 1, deleted: 0 },
    ];
    const facts = buildPreflightFacts({
      allChanges: changes,
      reviewedChanges: changes,
      fits: new Map([
        ['a.ts', 'full'],
        ['b.ts', 'partial'],
        ['c.ts', 'too_large'],
      ]),
    });

    expect(facts.files.map((file) => file.inDiff)).toStrictEqual(['full', 'partial', 'too_large']);
  });

  it('throws for a reviewed file that is missing from fits', () => {
    const change = { path: 'src/lost.ts', added: 1, deleted: 0 };

    expect(() =>
      buildPreflightFacts({ allChanges: [change], reviewedChanges: [change], fits: new Map() })
    ).toThrow('src/lost.ts');
  });

  it('lists a file in both lists once, with the reviewed counts', () => {
    const facts = buildPreflightFacts({
      allChanges: [{ path: 'a.ts', added: 9, deleted: 9 }],
      reviewedChanges: [{ path: 'a.ts', added: 2, deleted: 1 }],
      fits: new Map([['a.ts', 'full']]),
    });

    expect(facts.files).toStrictEqual([
      { path: 'a.ts', added: 2, deleted: 1, category: 'src', inDiff: 'full' },
    ]);
  });

  it('sorts files by changed lines, largest first, ties in input order', () => {
    const facts = buildPreflightFacts({
      allChanges: [
        { path: 'binary', added: null, deleted: null },
        { path: 'first', added: 2, deleted: 1 },
        { path: 'largest', added: 1, deleted: 9 },
        { path: 'second', added: 3, deleted: 0 },
      ],
      reviewedChanges: [],
      fits: new Map(),
    });

    expect(facts.files.map((file) => file.path)).toStrictEqual([
      'largest',
      'first',
      'second',
      'binary',
    ]);
  });

  it('gives 300 entries for 301 files, while totals and coverage count 301', () => {
    const changes = Array.from({ length: 301 }, (_, index) => ({
      path: `f${index}`,
      added: 2,
      deleted: 1,
    }));
    const facts = buildPreflightFacts({
      allChanges: changes,
      reviewedChanges: [],
      fits: new Map(),
    });

    expect(facts.files).toHaveLength(300);
    expect(facts.totals.src).toStrictEqual({ files: 301, added: 602, deleted: 301 });
    expect(facts.coverage.ignored).toBe(301);
  });

  it('stops files at 30,000 bytes of UTF-8 JSON, while totals and coverage count all', () => {
    // Each entry is 999 bytes (534 characters), so 29 of them make 29,001 bytes and 30 make 30,001.
    const changes = Array.from({ length: 40 }, (_, index) => ({
      path: `${'é'.repeat(465)}${String(index).padStart(3, '0')}`,
      added: 1,
      deleted: 1,
    }));
    const facts = buildPreflightFacts({
      allChanges: changes,
      reviewedChanges: changes,
      fits: new Map(changes.map((change) => [change.path, 'full'])),
    });

    expect(facts.files).toHaveLength(29);
    expect(facts.totals.src.files).toBe(40);
    expect(facts.coverage.full).toBe(40);
  });

  it('counts the added and deleted lines of each file under its own category', () => {
    const facts = buildPreflightFacts({
      allChanges: [
        { path: 'a.ts', added: 1, deleted: 2 },
        { path: 'a.json', added: 3, deleted: 4 },
        { path: 'a.spec.ts', added: 5, deleted: 6 },
        { path: 'a.md', added: 7, deleted: 8 },
        { path: 'a.snap', added: 9, deleted: 10 },
      ],
      reviewedChanges: [],
      fits: new Map(),
    });

    expect(facts.totals).toStrictEqual({
      src: { files: 1, added: 1, deleted: 2 },
      config: { files: 1, added: 3, deleted: 4 },
      test: { files: 1, added: 5, deleted: 6 },
      docs: { files: 1, added: 7, deleted: 8 },
      generated: { files: 1, added: 9, deleted: 10 },
    });
  });

  it('stops files at an oversized entry instead of taking a later smaller one', () => {
    const facts = buildPreflightFacts({
      allChanges: [
        { path: 'first', added: 3, deleted: 0 },
        { path: 'x'.repeat(30_000), added: 2, deleted: 0 },
        { path: 'last', added: 1, deleted: 0 },
      ],
      reviewedChanges: [],
      fits: new Map(),
    });

    expect(facts.files.map((file) => file.path)).toStrictEqual(['first']);
  });

  it('keeps every entry of a list whose JSON is exactly 30,000 bytes', () => {
    // 29 entries of 999 bytes and a last one of 998, with commas and brackets, make 30,000.
    const stem = 'é'.repeat(465);
    const threeDigit = Array.from(
      { length: 29 },
      (_, index) => `${stem}${String(index).padStart(3, '0')}`
    );
    const changes = [...threeDigit, `${stem}29`].map((path) => ({ path, added: 1, deleted: 1 }));
    const facts = buildPreflightFacts({
      allChanges: changes,
      reviewedChanges: changes,
      fits: new Map(changes.map((change) => [change.path, 'full'])),
    });

    expect(Buffer.byteLength(JSON.stringify(facts.files))).toBe(30_000);
    expect(facts.files).toHaveLength(30);
  });

  it('gives no files and every total at 0 for no files', () => {
    const none = { files: 0, added: 0, deleted: 0 };

    expect(
      buildPreflightFacts({ allChanges: [], reviewedChanges: [], fits: new Map() })
    ).toStrictEqual({
      files: [],
      totals: { src: none, config: none, test: none, docs: none, generated: none },
      coverage: { full: 0, partial: 0, ignored: 0, too_large: 0, binary: 0 },
    });
  });
});
