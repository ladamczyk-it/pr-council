import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';
import { parseDiff } from '#src/git/diff-lines.js';

import {
  claim,
  claimsAnswer,
  defense,
  diffText,
  evaluation,
  facts,
  fakeCouncil,
  mutatedThreads,
  verdict,
  whenPosting,
} from '../../test/helpers/fakeCouncil.js';

import type { CouncilConfig } from '#src/config/council-config.dto.js';

let council: Awaited<ReturnType<typeof fakeCouncil>>;

beforeEach(async () => {
  council = await fakeCouncil();
});

afterEach(async () => {
  await council.close();
});

const tasks = () => council.calls.map(({ task }) => task);

const reviewEvents = () =>
  council.github
    .posts()
    .filter(({ path }) => path.endsWith('/reviews'))
    .map(({ body }) => body?.event);

const reviewBodies = () => council.github.reviews.map(({ body }) => body);

describe('full consensus', () => {
  it('asks the judge to rule on nothing and posts one review', async () => {
    const id = await council.createCase();
    council.answers.push(
      claimsAnswer(claim('Only', { severity: 'BLOCKER' })),
      defense(['C1', 'CONCEDED']),
      verdict('All good.')
    );

    await council.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['claims', 'defense', 'verdict']);
    expect(council.calls[2].prompt).toContain('Rule on these claims: none\n');
    expect(reviewEvents()).toStrictEqual(['REQUEST_CHANGES']);
    expect(reviewBodies()).toStrictEqual([expect.stringContaining('Decided by consensus')]);
    expect(reviewBodies()[0]).toContain('All good.');
    await expect(council.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_CHANGES_REQUESTED',
      verdictSource: 'CONSENSUS',
      currentTurn: 3,
      githubReviewId: BigInt(council.github.reviews[0].fullDatabaseId),
      events: [{ turn: 1 }, { turn: 2 }, { role: 'JUDGE', payload: { event: 'REQUEST_CHANGES' } }],
    });
  });
});

describe('a deadlock', () => {
  it('resolves the overruled thread and links the sustained one that stays open', async () => {
    council.config.max_turns = 3;
    const id = await council.createCase();
    council.answers.push(
      claimsAnswer(claim('Blocking', { severity: 'BLOCKER' }), claim('Minor', { startLine: 11 })),
      defense(['C1', 'DEFENDED'], ['C2', 'DEFENDED']),
      evaluation(['C1', 'UPHELD'], ['C2', 'UPHELD']),
      verdict('One stands.', ['C1', 'OVERRULED'], ['C2', 'SUSTAINED'])
    );

    await council.orchestrator.run(id);

    const [overruled, sustained] = council.github.threads;
    expect(mutatedThreads(council.github)).toStrictEqual([overruled.id]);
    expect(overruled.comments.at(-1)?.body).toContain('C1: OVERRULED');
    expect(sustained.comments.at(-1)?.body).toContain('C2: SUSTAINED');
    expect(council.github.threads.map(({ comments }) => comments.length)).toStrictEqual([4, 4]);
    expect(reviewEvents()).toStrictEqual(['APPROVE']);
    expect(reviewBodies()[0]).toContain("Decided by the judge's ruling");
    expect(reviewBodies()[0]).toContain(
      `Still open: 1 ([C2 WARNING](https://github.com/acme/shop/pull/7#discussion_r${sustained.comments[0].fullDatabaseId}))`
    );
    await expect(council.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_APPROVED',
      verdictSource: 'JUDGE_RULING',
      claims: [
        { status: 'OVERRULED', isThreadResolved: true, judgeRationale: 'C1: OVERRULED.' },
        { status: 'SUSTAINED', isThreadResolved: false, judgeRationale: 'C2: SUSTAINED.' },
      ],
    });
  });
});

describe('no claims', () => {
  it('runs the prosecutor and the judge only, and approves', async () => {
    const id = await council.createCase();
    council.answers.push(claimsAnswer(), verdict('Nothing to object to.'));

    await council.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['claims', 'verdict']);
    expect(reviewEvents()).toStrictEqual(['APPROVE']);
    await expect(council.docket.load(id)).resolves.toMatchObject({ status: 'RESOLVED_APPROVED' });
  });
});

describe('an empty diff text', () => {
  const coverage = { full: 0, partial: 0, too_large: 0, binary: 0, ignored: 1 };
  const showNoText = () =>
    council.git.diff.mockResolvedValueOnce({
      text: '',
      facts: { ...facts, files: [facts.files[1]], coverage },
      files: new Map(),
    });

  it('runs only the judge and reviews with a comment', async () => {
    const id = await council.createCase();
    showNoText();
    council.answers.push(verdict('Nothing to read.'));

    await council.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['verdict']);
    expect(reviewEvents()).toStrictEqual(['COMMENT']);
    expect(reviewBodies()[0]).toContain('Ignored files: `a.lock`');
    await expect(council.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_COMMENTED',
      events: [{ turn: 1, role: 'JUDGE', payload: { event: 'COMMENT', scope: { coverage } } }],
    });
  });

  const failTheJudge = async () => {
    const id = await council.createCase();
    showNoText();
    council.answers.push(new Error('the judge is down'));
    await expect(council.orchestrator.run(id)).rejects.toThrow('the judge is down');

    return id;
  };

  it('asks the prosecutor first once the diff has text', async () => {
    const id = await failTheJudge();
    council.answers.push(
      claimsAnswer(claim('Blocking', { severity: 'BLOCKER' })),
      defense(['C1', 'CONCEDED']),
      verdict('It stands.')
    );

    await council.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['verdict', 'claims', 'defense', 'verdict']);
    expect(reviewEvents()).toStrictEqual(['REQUEST_CHANGES']);
  });

  it('asks only the judge again while the diff has no text', async () => {
    const id = await failTheJudge();
    showNoText();
    council.answers.push(verdict('Nothing to read.'));

    await council.orchestrator.run(id);

    expect(tasks()).toStrictEqual(['verdict', 'verdict']);
    expect(reviewEvents()).toStrictEqual(['COMMENT']);
  });
});

describe('a ruling the judge was not asked for', () => {
  it.each([
    ['on an agreed claim', 'C1'],
    ['on an unknown code', 'C9'],
  ])('%s rejects and saves nothing', async (_name, code) => {
    council.config.max_turns = 3;
    const id = await council.createCase();
    let before: unknown;
    let postCount: number | undefined;
    council.answers.push(
      claimsAnswer(claim('Agreed'), claim('Deadlocked', { startLine: 11 })),
      defense(['C1', 'CONCEDED'], ['C2', 'DEFENDED']),
      evaluation(['C2', 'UPHELD']),
      async () => {
        before = await council.docket.load(id);
        postCount = council.github.posts().length;
        return verdict('Ruled.', ['C2', 'SUSTAINED'], [code, 'OVERRULED']);
      }
    );

    await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);

    expect(before).toMatchObject({ currentTurn: 3 });
    await expect(council.docket.load(id)).resolves.toStrictEqual(before);
    expect(council.github.posts()).toHaveLength(postCount!);
  });
});

const partlyShown = {
  full: 1,
  partial: 1,
  too_large: 0,
  binary: 0,
  ignored: 1,
};

const showPartly = () =>
  council.git.diff.mockResolvedValueOnce({
    text: diffText,
    facts: { ...facts, coverage: partlyShown },
    files: parseDiff(diffText),
  });

describe('a partial file with no blocking claim', () => {
  it('gives a comment although the judge writes "Approved"', async () => {
    const id = await council.createCase();
    showPartly();
    council.answers.push(
      claimsAnswer(claim('Minor')),
      defense(['C1', 'CONCEDED']),
      verdict('Approved')
    );

    await council.orchestrator.run(id);

    expect(reviewEvents()).toStrictEqual(['COMMENT']);
    expect(reviewBodies()[0]).toContain('Reviewed by the Council without approval');
    await expect(council.docket.load(id)).resolves.toMatchObject({ status: 'RESOLVED_COMMENTED' });
  });
});

describe('a second run after a failure', () => {
  const debate = () => {
    council.config.max_turns = 3;
    council.answers.push(
      claimsAnswer(claim('Blocking', { severity: 'BLOCKER' })),
      defense(['C1', 'DEFENDED']),
      evaluation(['C1', 'UPHELD']),
      verdict('It stands.', ['C1', 'SUSTAINED'])
    );
  };

  it.each([
    [
      "after the judge's turn",
      () => whenPosting('C1: SUSTAINED', () => council.github.refuse(502)),
      'post reply failed with status 502',
    ],
    [
      'between the review and its saving',
      () =>
        jest
          .spyOn(council.docket, 'closeCase')
          .mockRejectedValueOnce(new Error('the database is locked')),
      'the database is locked',
    ],
  ])('%s posts one review without a checkout or a CLI call', async (_name, fail, message) => {
    const id = await council.createCase();
    debate();
    fail();
    await expect(council.orchestrator.run(id)).rejects.toThrow(message);

    await council.orchestrator.run(id);

    expect(council.github.reviews).toHaveLength(1);
    expect(council.github.threads.map(({ comments }) => comments.length)).toStrictEqual([4]);
    expect(council.git.checkout).toHaveBeenCalledTimes(1);
    expect(tasks()).toStrictEqual(['claims', 'defense', 'evaluation', 'verdict']);
    await expect(council.docket.load(id)).resolves.toMatchObject({
      status: 'RESOLVED_CHANGES_REQUESTED',
      githubReviewId: BigInt(council.github.reviews[0].fullDatabaseId),
    });
  });
});

describe('a max_diff_bytes raised before the second run', () => {
  it("doesn't change the verdict", async () => {
    const id = await council.createCase();
    council.config.diff = { max_diff_bytes: 1000 } as CouncilConfig['diff'];
    showPartly();
    council.answers.push(claimsAnswer(), verdict('Nothing found.'));
    whenPosting('Summary by the judge', () => council.github.refuse(502));
    await expect(council.orchestrator.run(id)).rejects.toThrow(
      'post review failed with status 502'
    );
    // The stub's diff is whole again, as a higher limit would make it.
    council.config.diff.max_diff_bytes = 1_000_000;

    await council.orchestrator.run(id);

    expect(reviewEvents()).toStrictEqual(['COMMENT', 'COMMENT']);
    expect(council.github.reviews).toHaveLength(1);
    await expect(council.docket.load(id)).resolves.toMatchObject({ status: 'RESOLVED_COMMENTED' });
  });
});
