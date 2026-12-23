import type { DiffFile } from './diff-lines.js';
import { categories, categorize, type Fit } from './preflight-facts.js';

export function fitDiff(
  files: DiffFile[],
  byteLimit: number
): { text: string; fits: Map<string, Fit> } {
  const rank = (file: DiffFile) => categories.indexOf(categorize(file.path));
  const size = (file: DiffFile) => Buffer.byteLength(file.chunks.join(''));
  const ordered = files.toSorted(
    (left, right) => rank(left) - rank(right) || size(left) - size(right)
  );
  let text = '';
  let bytesLeft = byteLimit;
  const fits = new Map<string, Fit>();
  for (const file of ordered) {
    let kept = 0;
    for (const chunk of file.chunks) {
      const length = Buffer.byteLength(chunk);
      if (length > bytesLeft) {
        break;
      }
      bytesLeft -= length;
      text += chunk;
      kept += 1;
    }
    const cut = kept === 0 ? 'too_large' : 'partial';
    fits.set(file.path, kept === file.chunks.length ? 'full' : cut);
  }
  return { text, fits };
}
