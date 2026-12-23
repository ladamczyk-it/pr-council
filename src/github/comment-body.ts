import type { RoleType } from '#generated/prisma/client.js';

export const roleLabels: Record<RoleType, string> = {
  PROSECUTOR: '🔍 Prosecutor',
  ATTORNEY: '🛡️ Attorney',
  JUDGE: '⚖️ Judge',
};

const ZWSP = '\u200B';
const bodyLengthLimit = 65_536;

// The rules over-match on purpose, inside code blocks too: Markdown is not parsed.
const sanitize = (text: string): string =>
  text
    // Mentions; a URL gets %40 so that the link still works.
    .replace(/https?:\/\/\S*|@/g, (found) =>
      found === '@' ? `@${ZWSP}` : found.replaceAll('@', '%40')
    )
    // Numeric entities, and the named ones for "@", tab and newline (the last two can hide a
    // suggestion fence).
    .replace(/&(?=#|commat;|Tab;|NewLine;)/g, `&${ZWSP}`)
    // HTML tags and comments, such as a forged marker; <https://...> autolinks stay.
    .replace(/<(?!https?:\/\/)(?=[a-z/!?])/gi, `<${ZWSP}`)
    // Images, which load remote content.
    .replace(/!(?=\[)/g, `!${ZWSP}`)
    // Chat commands: a "/" that starts a line.
    .replace(/^(?:(?![\r\n\u2028\u2029])\s)*(?=\/)/gm, `$&${ZWSP}`)
    // Committable suggestions. The lookbehind takes exactly three fence characters, which longer
    // fences contain too: a greedy run would be quadratic.
    .replace(/s(?=uggestion)(?<=[`~]{3}(?:(?![\r\n\u2028\u2029])\s)*s)/gi, `$&${ZWSP}`);

export const buildBody = (text: string, marker: string): string => {
  const sanitized = sanitize(text.slice(0, bodyLengthLimit));
  const whole = `${sanitized}\n\n${marker}`;
  if (text.length <= bodyLengthLimit && whole.length <= bodyLengthLimit) {
    return whole;
  }
  const ending = `\n\n[shortened]\n\n${marker}`;
  const head = sanitized.slice(0, bodyLengthLimit - ending.length).replace(/[\uD800-\uDBFF]$/, '');
  return head + ending;
};
