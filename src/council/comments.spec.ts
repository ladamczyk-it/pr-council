import { finalReviewText, noticeText, replyText } from './comments.js';

describe('replyText', () => {
  it.each([
    ['PROSECUTOR', 'UPHELD', '🔍 Prosecutor\n\n**C1: UPHELD**\n\nThe guard is missing.'],
    ['ATTORNEY', 'CONCEDED', '🛡️ Attorney\n\n**C1: CONCEDED**\n\nThe guard is missing.'],
    ['JUDGE', 'SUSTAINED', '⚖️ Judge\n\n**C1: SUSTAINED**\n\nThe guard is missing.'],
  ] as const)('writes the reply of the %s', (role, status, body) => {
    expect(replyText(role, { code: 'C1', status, text: 'The guard is missing.' })).toBe(body);
  });

  it('adds the proposed severity of a MITIGATED answer, then the citation as a code block', () => {
    const body = replyText('ATTORNEY', {
      code: 'C1',
      status: 'MITIGATED',
      text: 'Only tests call it.',
      proposedSeverity: 'NIT',
      citation: {
        file: 'src/cache.ts',
        startLine: 3,
        endLine: 5,
        quote: 'const cache = new Map();\nexport { cache };',
      },
    });

    expect(body).toBe(
      '🛡️ Attorney\n\n**C1: MITIGATED**\n\nOnly tests call it.\n\nProposed severity: NIT\n\n`src/cache.ts`, lines 3-5\n\n```\nconst cache = new Map();\nexport { cache };\n```'
    );
  });

  it('names a single cited line without a range', () => {
    const body = replyText('ATTORNEY', {
      code: 'C1',
      status: 'DEFENDED',
      text: 'It is bounded.',
      citation: { file: 'src/keys.ts', startLine: 9, endLine: 9, quote: 'const keys = 3;' },
    });

    expect(body).toBe(
      '🛡️ Attorney\n\n**C1: DEFENDED**\n\nIt is bounded.\n\n`src/keys.ts`, line 9\n\n```\nconst keys = 3;\n```'
    );
  });

  it('fences a quote that holds four backticks with five', () => {
    const body = replyText('ATTORNEY', {
      code: 'C1',
      status: 'DEFENDED',
      text: 'The docs say so.',
      citation: { file: 'README.md', startLine: 1, endLine: 3, quote: '````md\n```js\n````' },
    });

    expect(body).toBe(
      '🛡️ Attorney\n\n**C1: DEFENDED**\n\nThe docs say so.\n\n`README.md`, lines 1-3\n\n`````\n````md\n```js\n````\n`````'
    );
  });
});

type Review = Parameters<typeof finalReviewText>[1];

const councilCase = { id: 12, repo: 'acme/shop', prNumber: 7 };

const claim = (
  code: string,
  status: Review['claims'][number]['status'],
  severity: string,
  rest: Partial<Review['claims'][number]> = {}
) => ({ code, status, severity, proposedSeverity: null, githubRootCommentId: null, ...rest });

const nothingToList: Review = {
  event: 'APPROVE',
  verdictSource: 'CONSENSUS',
  claims: [],
  scope: {
    coverage: { full: 2, partial: 0, ignored: 0, too_large: 0, binary: 0 },
    ignoredFiles: [],
    droppedSeverities: [],
  },
  summary: 'Nothing to fix.',
};

const review = (changes: Partial<Review>): string =>
  finalReviewText(councilCase, { ...nothingToList, ...changes });

const approval = (...bullets: string[]): string =>
  [
    '⚖️ Judge',
    '**Approved by the Council (Case 12)**',
    ['- Decided by consensus', ...bullets].join('\n'),
    'Summary by the judge:',
    'Nothing to fix.',
  ].join('\n\n');

describe('finalReviewText', () => {
  it('writes the example of the contract', () => {
    const body = review({
      event: 'REQUEST_CHANGES',
      verdictSource: 'JUDGE_RULING',
      claims: [
        claim('C1', 'CONCEDED', 'BLOCKER', { githubRootCommentId: 1000n }),
        claim('C2', 'DISMISSED', 'BLOCKER', {
          proposedSeverity: 'NIT',
          githubRootCommentId: 1001n,
        }),
        claim('C3', 'SUSTAINED', 'WARNING'),
        claim('C4', 'OVERRULED', 'WARNING'),
        claim('C5', 'DISMISSED', 'NIT'),
      ],
      scope: {
        coverage: { full: 3, partial: 1, ignored: 5, too_large: 1, binary: 1 },
        ignoredFiles: ['a.lock', 'b.lock'],
        droppedSeverities: ['NIT', 'BLOCKER', 'NIT', 'NIT'],
      },
      summary: '<summary>',
    });

    expect(body).toBe(`⚖️ Judge

**Changes requested by the Council (Case 12)**

- Decided by the judge's ruling
- Still open: 2 ([C1 BLOCKER](https://github.com/acme/shop/pull/7#discussion_r1000), C3 WARNING)
- Dropped: 3, of which downgraded: 1
- Not reviewed: 5 ignored, 1 too large, 1 partly shown, 1 binary
- Ignored files: \`a.lock\`, \`b.lock\` and 3 more
- Over the limit of 20 claims, not debated: 4 (1 BLOCKER, 3 NIT)

Summary by the judge:

<summary>`);
  });

  it('writes only the headline, first line and summary of an approval with nothing to list', () => {
    expect(review({})).toBe(approval());
  });

  it('counts conceded and sustained claims as still open, blocking or not, and links only those with a comment', () => {
    const body = review({
      claims: [
        claim('C1', 'CONCEDED', 'NIT'),
        claim('C2', 'SUSTAINED', 'WARNING', { githubRootCommentId: 9007199254740993n }),
        claim('C3', 'SUSTAINED', 'NIT'),
      ],
    });

    expect(body).toBe(
      approval(
        '- Still open: 3 (C1 NIT, [C2 WARNING](https://github.com/acme/shop/pull/7#discussion_r9007199254740993), C3 NIT)'
      )
    );
  });

  it('counts as downgraded only the dropped claims that have a proposed severity', () => {
    const proposedSeverity = 'NIT';
    const body = review({
      claims: [
        claim('C1', 'DISMISSED', 'BLOCKER', { proposedSeverity }),
        claim('C2', 'DISMISSED', 'BLOCKER', { proposedSeverity }),
        claim('C3', 'OVERRULED', 'WARNING', { proposedSeverity }),
        claim('C4', 'DISMISSED', 'WARNING'),
        claim('C5', 'OVERRULED', 'WARNING'),
        claim('C6', 'SUSTAINED', 'WARNING', { proposedSeverity }),
      ],
    });

    expect(body).toBe(
      approval('- Still open: 1 (C6 WARNING)', '- Dropped: 5, of which downgraded: 3')
    );
  });

  it('counts dropped claims without a note when none was downgraded', () => {
    const body = review({
      claims: [claim('C1', 'DISMISSED', 'BLOCKER'), claim('C2', 'OVERRULED', 'WARNING')],
    });

    expect(body).toBe(approval('- Dropped: 2'));
  });

  // The scope holds at most 50 names; 55 tell the cap apart from counting the names given.
  it.each([50, 55])('shows 50 of 60 ignored files when given %i names', (given) => {
    const names = Array.from({ length: given }, (_, index) => `f${index + 1}.lock`);
    const body = review({
      scope: {
        ...nothingToList.scope,
        coverage: { full: 2, partial: 0, ignored: 60, too_large: 0, binary: 0 },
        ignoredFiles: names,
      },
    });
    const shown = names
      .slice(0, 50)
      .map((name) => `\`${name}\``)
      .join(', ');

    expect(body).toBe(
      approval('- Not reviewed: 60 ignored', `- Ignored files: ${shown} and 10 more`)
    );
  });

  it('leaves out the names line when the scope names no ignored file', () => {
    const body = review({
      scope: {
        ...nothingToList.scope,
        coverage: { full: 2, partial: 0, ignored: 4, too_large: 0, binary: 0 },
      },
    });

    expect(body).toBe(approval('- Not reviewed: 4 ignored'));
  });

  it.each([
    ['a\nb```c``d.lock', '````a b```c``d.lock````'],
    ['`x\r\n\ny`', '`` `x y` ``'],
  ])('keeps the file name %j on one line inside its code span', (name, span) => {
    const body = review({
      scope: {
        ...nothingToList.scope,
        coverage: { full: 2, partial: 0, ignored: 1, too_large: 0, binary: 0 },
        ignoredFiles: [name],
      },
    });

    expect(body).toBe(approval('- Not reviewed: 1 ignored', `- Ignored files: ${span}`));
  });

  it('says that no file could be reviewed when none was read', () => {
    const body = review({
      event: 'COMMENT',
      scope: {
        ...nothingToList.scope,
        coverage: { full: 0, partial: 0, ignored: 0, too_large: 2, binary: 1 },
      },
    });

    expect(body).toBe(
      [
        '⚖️ Judge',
        '**Reviewed by the Council without approval (Case 12)**',
        '- Decided by consensus\n- No file could be reviewed\n- Not reviewed: 2 too large, 1 binary',
        'Summary by the judge:',
        'Nothing to fix.',
      ].join('\n\n')
    );
  });

  it('does not say that no file could be reviewed when one was partly read', () => {
    const body = review({
      scope: {
        ...nothingToList.scope,
        coverage: { full: 0, partial: 1, ignored: 0, too_large: 0, binary: 0 },
      },
    });

    expect(body).toBe(approval('- Not reviewed: 1 partly shown'));
  });

  it('states the verdict before a summary that says "Approved"', () => {
    const body = review({ event: 'REQUEST_CHANGES', summary: 'Approved' });

    expect(body).toBe(
      '⚖️ Judge\n\n**Changes requested by the Council (Case 12)**\n\n- Decided by consensus\n\nSummary by the judge:\n\nApproved'
    );
  });
});

describe('noticeText', () => {
  it('names the case without "#" and gives the reason', () => {
    expect(noticeText(12, 'the diff is too large')).toBe(
      'Case 12 could not be reviewed: the diff is too large'
    );
  });
});
