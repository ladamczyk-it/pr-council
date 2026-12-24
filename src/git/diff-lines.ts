// inclusive, new side
interface LineRange {
  startLine: number;
  endLine: number;
}

export interface DiffFile {
  path: string;
  chunks: string[]; // concatenated, they are the exact diff text of the file
  ranges: LineRange[];
}

export type DiffFiles = ReadonlyMap<string, LineRange[]>;

const controlCharacters = new Map([
  ['a', 7],
  ['b', 8],
  ['t', 9],
  ['n', 10],
  ['v', 11],
  ['f', 12],
  ['r', 13],
]);

function unquote(name: string): string {
  if (!name.startsWith('"')) {
    return name;
  }
  // odd indices are the escapes; an octal one is a single byte of a UTF-8 character
  const parts = name.slice(1, -1).split(/(\\(?:[0-7]{3}|.))/);
  const bytes = parts.map((part, index) => {
    if (index % 2 === 0) {
      return Buffer.from(part);
    }
    const byte =
      part.length === 4
        ? Number.parseInt(part.slice(1), 8)
        : (controlCharacters.get(part[1]) ?? part.charCodeAt(1));
    return Buffer.from([byte]);
  });
  return Buffer.concat(bytes).toString();
}

// git writes the same name twice here, so the middle is the split even if the name holds " b/"
function secondName(names: string): string {
  return unquote(names.slice((names.length + 1) / 2)).slice('b/'.length);
}

// Line starts are (?<![^\n]), not ^ with m: a \r or U+2028 in untrusted content must not start a line.
function parseSection(section: string): DiffFile {
  const renamedTo = /(?<![^\n])rename to ([^\n]*)/.exec(section)?.[1];
  const path = renamedTo
    ? unquote(renamedTo)
    : secondName(section.split('\n', 1)[0].slice('diff --git '.length));
  const ranges = [...section.matchAll(/(?<![^\n])@@ -\S+ \+(\d+)(?:,(\d+))? @@/g)]
    .filter(([, , count]) => count !== '0')
    .map(([, start, count = '1']) => ({
      startLine: Number(start),
      endLine: Number(start) + Number(count) - 1,
    }));
  // the header stays glued to the first hunk, so every chunk after it starts at a later hunk
  const cuts = [...section.matchAll(/(?<![^\n])@@ /g)].slice(1).map(({ index }) => index);
  const chunks = [0, ...cuts].map((cut, index) => section.slice(cut, cuts[index]));
  return { path, chunks, ranges };
}

export function splitDiff(diff: string): DiffFile[] {
  const starts = [...diff.matchAll(/(?<![^\n])diff --git /g)].map(({ index }) => index);
  const files = new Map<string, DiffFile>();
  starts.forEach((start, index) => {
    const file = parseSection(diff.slice(start, starts[index + 1]));
    const earlier = files.get(file.path);
    if (earlier) {
      earlier.chunks.push(...file.chunks);
      earlier.ranges.push(...file.ranges);
    } else {
      files.set(file.path, file);
    }
  });
  return [...files.values()];
}

export function parseDiff(diff: string): DiffFiles {
  return new Map(splitDiff(diff).map(({ path, ranges }) => [path, ranges]));
}

export function canAnchor(
  files: DiffFiles,
  path: string,
  startLine: number,
  endLine: number
): boolean {
  const ranges = files.get(path) ?? [];
  return (
    startLine <= endLine &&
    ranges.some((range) => startLine >= range.startLine && endLine <= range.endLine)
  );
}
