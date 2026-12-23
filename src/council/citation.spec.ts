import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RetryableError } from '#src/common/retryable-error.js';

import { checkCitation } from './citation.js';

let workspace: string;
let clonePath: string;

beforeAll(() => {
  workspace = mkdtempSync(join(tmpdir(), 'citation-'));
  clonePath = join(workspace, 'clone');
  mkdirSync(join(clonePath, 'src'), { recursive: true });
  writeFileSync(
    join(clonePath, 'src/a.ts'),
    'const first = 1;\nif (first) {\n  run(first);\n}\nconst last = 2;\n'
  );
  mkdirSync(join(clonePath, '.git'));
  writeFileSync(join(clonePath, '.git/config'), 'const first = 1;\n');
  writeFileSync(join(workspace, 'outside.ts'), 'const first = 1;\n');
  symlinkSync('../outside.ts', join(clonePath, 'out.ts'));
  symlinkSync('src/a.ts', join(clonePath, 'in.ts'));
  writeFileSync(join(clonePath, 'breaks.ts'), 'one\rtwo\u2028three\nconst target = 3;\n');
  writeFileSync(join(clonePath, 'big.ts'), 'const first = 1;\n');
  truncateSync(join(clonePath, 'big.ts'), 10_000_001);
});

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true });
});

const cite = (quote: string, startLine = 1, endLine = startLine, file = 'src/a.ts') =>
  checkCitation(clonePath, { file, startLine, endLine, quote });

const outcomeOf = (...citation: Parameters<typeof cite>) =>
  cite(...citation).then(
    () => 'passed',
    (error: Error) => ({
      isRetryable: error instanceof RetryableError,
      namesClone: error.message.includes(clonePath),
    })
  );

const refused = { isRetryable: true, namesClone: false };

describe('checkCitation', () => {
  it.each([
    ['as written', 'if (first) {\n  run(first);\n}'],
    ['with other indentation and line breaks', '\tif (first) { run(first); }'],
  ])('passes a real quote %s', async (_case, quote) => {
    await expect(cite(quote, 2, 4)).resolves.toBeUndefined();
  });

  it('throws for a quote found only outside the cited lines', async () => {
    await expect(outcomeOf('const last = 2;', 2, 4)).resolves.toStrictEqual(refused);
  });

  it('throws for a quote that is empty without whitespace', async () => {
    await expect(outcomeOf(' \n\t ', 2, 4)).resolves.toStrictEqual(refused);
  });

  it.each([
    ['a path out of the clone', '../outside.ts'],
    ['a path through a folder and back', 'x/../src/a.ts'],
    ['a file in .git', '.git/config'],
    ['a symlink out of the clone', 'out.ts'],
    ['a symlink to another file in the clone', 'in.ts'],
    ['a folder', 'src'],
    ['a missing file', 'src/missing.ts'],
  ])('throws for %s', async (_case, file) => {
    await expect(outcomeOf('const first = 1;', 1, 1, file)).resolves.toStrictEqual(refused);
  });

  it('throws for an absolute path', async () => {
    const absolutePath = join(clonePath, 'src/a.ts');

    await expect(outcomeOf('const first = 1;', 1, 1, absolutePath)).resolves.toStrictEqual(refused);
  });

  it('throws for a file of 10,000,001 bytes', async () => {
    await expect(outcomeOf('const first = 1;', 1, 1, 'big.ts')).resolves.toStrictEqual(refused);
  });

  it.each([
    ['an endLine past the last line', 5, 6],
    ['an endLine before startLine', 3, 2],
  ])('throws for %s', async (_case, startLine, endLine) => {
    await expect(outcomeOf('const last = 2;', startLine, endLine)).resolves.toStrictEqual(refused);
  });

  it('counts only \\n as a line break, not \\r or U+2028', async () => {
    await expect(cite('const target = 3;', 2, 2, 'breaks.ts')).resolves.toBeUndefined();
  });
});
