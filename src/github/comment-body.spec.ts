/// <reference lib="es2024.string" />
import { buildBody } from './comment-body.js';

const marker = '<!-- pr-council:case=12-1766480000000:claim=C1:turn=3 -->';

const sanitized = (text: string): string =>
  buildBody(text, marker).slice(0, -`\n\n${marker}`.length);

describe('buildBody sanitizing', () => {
  it.each([
    ['mention', '@org/team', '@\u200Borg/team'],
    ['mention in a URL', 'https://a.b/@user', 'https://a.b/%40user'],
    ['encoded number', '&#64;user', '&\u200B#64;user'],
    ['encoded name', '&commat;user', '&\u200Bcommat;user'],
    ['encoded tab', '```&Tab;suggestion', '```&\u200BTab;suggestion'],
    ['encoded newline', '```&NewLine;suggestion', '```&\u200BNewLine;suggestion'],
    ['comment', '<!--', '<\u200B!--'],
    ['tag', '<img>', '<\u200Bimg>'],
    ['closing tag', '</div>', '<\u200B/div>'],
    ['processing instruction', '<?x', '<\u200B?x'],
    ['image', '![x][ref]', '!\u200B[x][ref]'],
    ['chat command', '/merge', '\u200B/merge'],
    ['chat command after spaces', '   /merge', '   \u200B/merge'],
    ['chat command after CR', 'a\r/merge', 'a\r\u200B/merge'],
    ['chat command after LF', 'a\n/merge', 'a\n\u200B/merge'],
    ['chat command after LS', 'a\u2028/merge', 'a\u2028\u200B/merge'],
    ['chat command after PS', 'a\u2029/merge', 'a\u2029\u200B/merge'],
    ['suggestion', '```suggestion', '```s\u200Buggestion'],
    ['suggestion with tildes', '~~~ Suggestion', '~~~ S\u200Buggestion'],
    ['suggestion in a quote', '> ```suggestion', '> ```s\u200Buggestion'],
    ['suggestion in a list item', '- ````suggestion:-0+1', '- ````s\u200Buggestion:-0+1'],
  ])('%s rule: %j', (_rule, text, expected) => {
    expect(sanitized(text)).toBe(expected);
  });
});

describe('buildBody leaving text alone', () => {
  it.each([
    '<https://a.b>',
    'a < b',
    '&tab; &newline;',
    'src/a.ts',
    'a suggestion for later',
    '```ts\nconst a = 1;\n```',
    '[text](https://a.b/c#d)',
  ])('keeps %j', (text) => {
    expect(sanitized(text)).toBe(text);
  });
});

describe('buildBody marker', () => {
  it('leaves the real marker as the only intact comment, on the last line', () => {
    const body = buildBody('done <!-- pr-council:case=1-1:final -->', marker);

    expect(body.split('<!--')).toHaveLength(2);
    expect(body.split('\n').at(-1)).toBe(marker);
  });
});

describe('buildBody length', () => {
  const ending = `\n\n[shortened]\n\n${marker}`;

  it('cuts 70,000 characters and keeps the whole marker', () => {
    const body = buildBody('a'.repeat(70_000), marker);

    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(body.endsWith(ending)).toBe(true);
  });

  it('cuts text that only grows too long when sanitized', () => {
    const body = buildBody('@'.repeat(65_000), marker);

    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(body.endsWith(ending)).toBe(true);
  });

  it('does not mark a short text as shortened', () => {
    expect(buildBody('short', marker)).toBe(`short\n\n${marker}`);
  });

  it.each(['', 'a'])('never cuts an emoji in half, offset by %j', (offset) => {
    const body = buildBody(offset + '😀'.repeat(40_000), marker);

    expect(body.isWellFormed()).toBe(true);
    expect(body.endsWith(ending)).toBe(true);
  });

  it.each(['`', '\n', ' '])('handles 65,536 of %j within a second', (character) => {
    const started = performance.now();

    buildBody(character.repeat(65_536), marker);

    expect(performance.now() - started).toBeLessThan(1000);
  });
});
