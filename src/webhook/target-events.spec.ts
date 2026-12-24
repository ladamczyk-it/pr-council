import { parseTargetEvents } from './target-events.js';

const all = ['opened', 'synchronize', 'reopened', 'ready_for_review', 'edited'];

describe('parseTargetEvents', () => {
  it.each([undefined, ''])('gives all five actions for %p', (value) => {
    expect(parseTargetEvents(value)).toStrictEqual(new Set(all));
  });

  it('gives a subset', () => {
    expect(parseTargetEvents('opened,edited')).toStrictEqual(new Set(['opened', 'edited']));
  });

  it('allows spaces around names', () => {
    expect(parseTargetEvents(' opened , reopened ')).toStrictEqual(new Set(['opened', 'reopened']));
  });

  it.each([
    ['opened,closed', '"closed"'],
    ['Opened', '"Opened"'],
    ['opened,', '""'],
  ])('refuses %p and names %s', (value, item) => {
    expect(() => parseTargetEvents(value)).toThrow(`TARGET_EVENTS: ${item} is not one of`);
  });
});
