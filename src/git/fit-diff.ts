import type { DiffFile } from './diff-lines.js';
import { categories, categorize, type Fit } from './preflight-facts.js';

export function fitDiff(
  files: DiffFile[],
  byteLimit: number
): { text: string; fits: Map<string, Fit> } {
  const measured = files.map((file) => ({
    file,
    rank: categories.indexOf(categorize(file.path)),
    size: Buffer.byteLength(file.chunks.join('')),
  }));
  const ordered = measured.toSorted(
    (left, right) => left.rank - right.rank || left.size - right.size
  );
  let text = '';
  let bytesLeft = byteLimit;
  const fits = new Map<string, Fit>();
  for (const { file } of ordered) {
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
    const fitWhenNotFull = kept === 0 ? 'too_large' : 'partial';
    fits.set(file.path, kept === file.chunks.length ? 'full' : fitWhenNotFull);
  }
  return { text, fits };
}
