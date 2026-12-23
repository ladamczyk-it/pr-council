export const categories = ['src', 'config', 'test', 'docs', 'generated'] as const; // also the fitting order

type Category = (typeof categories)[number];

type InDiff = 'full' | 'partial' | 'ignored' | 'too_large' | 'binary';

interface FileChange {
  path: string;
  added: number | null; // null for binary
  deleted: number | null;
}

const toCount = (field: string): number | null => (field === '-' ? null : Number(field));

// The first rule that matches wins. `(^|\/)name\/` is a folder, `(^|\/)name$` a file name.
const categoryRules: [Category, RegExp[]][] = [
  [
    'generated',
    [
      /(^|\/)(dist|build|coverage|generated)\//,
      /(\.min\.[^/]*|\.snap|\.map|\.lock|-lock\.json|-lock\.yaml)$/,
      /(^|\/)(npm-shrinkwrap\.json|go\.sum)$/,
    ],
  ],
  ['test', [/(^|\/)(test|tests|__tests__|e2e)\//, /\.(spec|test)\.[^/]*$/]],
  ['docs', [/(^|\/)docs\//, /\.(md|mdx|txt)$/, /(^|\/)LICENSE[^/]*$/]],
  [
    'config',
    [/(^|\/)\./, /\.(json|yml|yaml|toml|ini)$/, /\.config\.[^/]*$/, /(^|\/)Dockerfile[^/]*$/],
  ],
];

export function categorize(path: string): Category {
  const rule = categoryRules.find(([, patterns]) => patterns.some((pattern) => pattern.test(path)));
  return rule?.[0] ?? 'src';
}

export function parseNumstat(output: string): FileChange[] {
  const fields = output.split('\0');
  const changes: FileChange[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const entry = fields[index] ?? '';
    if (entry === '') {
      continue;
    }
    // Only the first two TABs separate fields: a raw name can hold TABs and newlines.
    const firstTab = entry.indexOf('\t');
    const secondTab = entry.indexOf('\t', firstTab + 1);
    const added = entry.slice(0, firstTab);
    const deleted = entry.slice(firstTab + 1, secondTab);
    const name = entry.slice(secondTab + 1);
    // A rename has an empty name, followed by the old and the new one.
    let path = name;
    if (name === '') {
      index += 2;
      path = fields[index] ?? '';
    }
    changes.push({ path, added: toCount(added), deleted: toCount(deleted) });
  }
  return changes;
}

export interface PreflightFacts {
  files: (FileChange & { category: Category; inDiff: InDiff })[];
  totals: Record<Category, { files: number; added: number; deleted: number }>;
  coverage: Record<InDiff, number>;
}

const maximumListedFiles = 300;

const maximumListedBytes = 30_000;

const changedLines = (change: FileChange): number => (change.added ?? 0) + (change.deleted ?? 0);

// The longest head of the list within both limits.
function listed(files: PreflightFacts['files']): PreflightFacts['files'] {
  const head = files.slice(0, maximumListedFiles);
  let bytes = '[]'.length;
  const end = head.findIndex((file, index) => {
    bytes += Buffer.byteLength(JSON.stringify(file)) + (index === 0 ? 0 : ','.length);
    return bytes > maximumListedBytes;
  });
  return end === -1 ? head : head.slice(0, end);
}

export function buildPreflightFacts(input: {
  allChanges: FileChange[];
  reviewedChanges: FileChange[];
  fits: ReadonlyMap<string, 'full' | 'partial' | 'too_large'>;
}): PreflightFacts {
  const reviewedPaths = new Set(input.reviewedChanges.map((change) => change.path));
  const inDiffOf = (change: FileChange): InDiff => {
    if (!reviewedPaths.has(change.path)) {
      return 'ignored';
    }
    if (change.added === null || change.deleted === null) {
      return 'binary';
    }
    const fit = input.fits.get(change.path);
    // A file that did not join must never count as reviewed.
    if (fit === undefined) {
      throw new Error(`No fit for reviewed file ${JSON.stringify(change.path)}`);
    }
    return fit;
  };
  const counted = [
    ...input.reviewedChanges,
    ...input.allChanges.filter((change) => !reviewedPaths.has(change.path)),
  ];
  const sorted = counted.toSorted((left, right) => changedLines(right) - changedLines(left));
  const files = sorted.map((change) => ({
    ...change,
    category: categorize(change.path),
    inDiff: inDiffOf(change),
  }));
  const totals = Object.fromEntries(
    categories.map((category) => [category, { files: 0, added: 0, deleted: 0 }])
  ) as PreflightFacts['totals'];
  const coverage = { full: 0, partial: 0, ignored: 0, too_large: 0, binary: 0 };
  for (const file of files) {
    const total = totals[file.category];
    total.files += 1;
    total.added += file.added ?? 0;
    total.deleted += file.deleted ?? 0;
    coverage[file.inDiff] += 1;
  }
  return { files: listed(files), totals, coverage };
}
