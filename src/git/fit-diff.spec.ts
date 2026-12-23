import { parseDiff, splitDiff } from './diff-lines.js';
import { fitDiff } from './fit-diff.js';

const hunk = (start: number, content: string): string =>
  `@@ -${start} +${start} @@\n-old\n+${content}\n`;

const header = (path: string): string =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`;

const section = (path: string, ...hunks: string[]): string => header(path) + hunks.join('');

const bytes = (text: string): number => Buffer.byteLength(text);

const fit = (byteLimit: number, ...sections: string[]): ReturnType<typeof fitDiff> =>
  fitDiff(splitDiff(sections.join('')), byteLimit);

const unlimited = 1_000_000;

describe('fitDiff', () => {
  it('puts files in category order when everything fits', () => {
    const generated = section('dist/a.js', hunk(1, 'a'));
    const docs = section('README.md', hunk(1, 'a'));
    const test = section('a.spec.ts', hunk(1, 'a'));
    const config = section('a.json', hunk(1, 'a'));
    const source = section('a.ts', hunk(1, 'a'));

    expect(fit(unlimited, generated, docs, test, config, source).text).toBe(
      source + config + test + docs + generated
    );
  });

  it('puts the smaller diff of a category first, equal sizes in input order', () => {
    const big = section('big.ts', hunk(1, 'a long added line'));
    const second = section('b.ts', hunk(1, 'a'));
    const first = section('a.ts', hunk(1, 'a'));

    expect(fit(unlimited, big, second, first).text).toBe(second + first + big);
  });

  it('takes a diff exactly at the limit in full', () => {
    const diff = section('a.ts', hunk(1, 'a'), hunk(9, 'b'));

    const result = fit(bytes(diff), diff);

    expect(result.text).toBe(diff);
    expect(result.fits).toStrictEqual(new Map([['a.ts', 'full']]));
  });

  it('cuts the last file to partial one byte over the limit', () => {
    const small = section('a.ts', hunk(1, 'a'));
    const last = section('b.ts', hunk(1, 'a'), hunk(9, 'b'));

    const result = fit(bytes(small + last) - 1, small, last);

    expect(result.text).toBe(small + section('b.ts', hunk(1, 'a')));
    expect(result.fits.get('b.ts')).toBe('partial');
  });

  it('leaves out a file whose first chunk does not fit', () => {
    const diff = section('a.ts', hunk(1, 'a'));

    const result = fit(bytes(diff) - 1, diff);

    expect(result.text).toBe('');
    expect(result.fits).toStrictEqual(new Map([['a.ts', 'too_large']]));
  });

  it('still includes a later, smaller file after one that did not fit', () => {
    const source = section('a.ts', hunk(1, 'a long added line'));
    const docs = section('a.md', hunk(1, 'a'));

    const result = fit(bytes(docs), source, docs);

    expect(result.text).toBe(docs);
    expect(result.fits).toStrictEqual(
      new Map([
        ['a.ts', 'too_large'],
        ['a.md', 'full'],
      ])
    );
  });

  it('leaves out every chunk after the first one that does not fit', () => {
    const first = section('a.ts', hunk(1, 'a'));
    const diff = first + hunk(9, 'a long added line') + hunk(20, 'b');

    const result = fit(bytes(first + hunk(20, 'b')), diff);

    expect(result.text).toBe(first);
    expect(result.fits.get('a.ts')).toBe('partial');
  });

  it('counts UTF-8 bytes, not characters', () => {
    const wide = section('a.ts', hunk(1, 'ééé'));
    const narrow = section('b.ts', hunk(1, 'aaaa'));

    expect(fit(unlimited, wide, narrow).text).toBe(narrow + wide);
    expect(fit(wide.length, wide).fits.get('a.ts')).toBe('too_large');
  });

  it('gives a cut text that parses to exactly the full and partial files', () => {
    const whole = section('a.ts', hunk(1, 'a'));
    const cut = section('b.ts', hunk(1, 'a'), hunk(9, 'a long added line'));
    const left = section('c.md', hunk(1, 'a long added line'));

    const { text } = fit(bytes(whole + section('b.ts', hunk(1, 'a'))), whole, cut, left);

    expect([...parseDiff(text).keys()]).toStrictEqual(['a.ts', 'b.ts']);
  });

  it('gives an empty text and no fits for no files', () => {
    expect(fitDiff([], unlimited)).toStrictEqual({ text: '', fits: new Map() });
  });
});
