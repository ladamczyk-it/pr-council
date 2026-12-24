import { readFile, realpath, stat } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';

import { RetryableError } from '#src/common/retryable-error.js';

interface Citation {
  file: string;
  startLine: number;
  endLine: number;
  quote: string;
}

const fileByteLimit = 10_000_000;

const withoutWhitespace = (text: string): string => text.replace(/\s/g, '');

// Node's own errors name the full path, so they are replaced, not wrapped.
const failRead = (): never => {
  throw new RetryableError('the cited file could not be read');
};

async function readCitedFile(clonePath: string, file: string): Promise<string> {
  const rootPath = await realpath(clonePath).catch(failRead);
  const filePath = await realpath(resolve(rootPath, file)).catch(failRead);

  // Equality refuses symlinks and detours; the prefix refuses `../` paths, which equal themselves.
  if (!filePath.startsWith(rootPath + sep) || relative(rootPath, filePath) !== file) {
    throw new RetryableError('the cited path is not a file of the repository');
  }

  if (file === '.git' || file.startsWith(`.git${sep}`)) {
    throw new RetryableError('.git cannot be cited');
  }

  const stats = await stat(filePath).catch(failRead);

  if (!stats.isFile() || stats.size > fileByteLimit) {
    throw new RetryableError(`the cited path is not a file of at most ${fileByteLimit} bytes`);
  }

  return readFile(filePath, 'utf8').catch(failRead);
}

export async function checkCitation(clonePath: string, citation: Citation): Promise<void> {
  if (citation.endLine < citation.startLine) {
    throw new RetryableError('endLine is before startLine');
  }

  const text = await readCitedFile(clonePath, citation.file);
  // Only `\n` ends a line, as in the numbering the repository tools show the roles.
  const lines = text.replace(/\n$/, '').split('\n');

  if (citation.endLine > lines.length) {
    throw new RetryableError(`the last line of the file is ${lines.length}`);
  }

  const cited = lines.slice(citation.startLine - 1, citation.endLine).join('');
  const quote = withoutWhitespace(citation.quote);

  if (!quote || !withoutWhitespace(cited).includes(quote)) {
    throw new RetryableError('the quote is not in the cited lines');
  }
}
