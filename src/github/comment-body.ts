const ZWSP = '\u200B';
const bodyLengthLimit = 65_536;

const sanitize = (text: string): string =>
  text
    .replace(/https?:\/\/\S*|@/g, (found) =>
      found === '@' ? `@${ZWSP}` : found.replaceAll('@', '%40')
    )
    .replace(/&(?=#|commat;)/g, `&${ZWSP}`)
    .replace(/<(?!https?:\/\/)(?=[a-z/!?])/gi, `<${ZWSP}`)
    .replace(/!(?=\[)/g, `!${ZWSP}`)
    .replace(/^(?:(?![\r\n\u2028\u2029])\s)*(?=\/)/gm, `$&${ZWSP}`)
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
