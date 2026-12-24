import { Logger } from '@nestjs/common';
import { jest } from '@jest/globals';

import { RetryableError } from '#src/common/retryable-error.js';
import { UnreviewableError } from '#src/common/unreviewable-error.js';
import { noticeText } from '#src/council/comments.js';

import {
  beforeEachPost,
  claim,
  claimsAnswer,
  defense,
  evaluation,
  facts,
  fakeCouncil,
  verdict,
} from '../../test/helpers/fakeCouncil.js';

import type { CaseStatus } from '#generated/prisma/enums.js';

let council: Awaited<ReturnType<typeof fakeCouncil>>;

beforeEach(async () => {
  council = await fakeCouncil();
});

afterEach(async () => {
  await council.close();
});

const supersede = (id: number) =>
  council.prisma.case.update({ where: { id }, data: { status: 'SUPERSEDED' } });

const twoClaims = () => claimsAnswer(claim('First'), claim('Second', { startLine: 11 }));

describe('a case superseded', () => {
  /** Supersedes the case while the first post holding `text` is on its way. */
  const supersedeWhenPosting = (id: number, text: string) => {
    let postCount: number | undefined;
    beforeEachPost(async (_path, body) => {
      if (postCount === undefined && body.includes(text)) {
        // GitHub has not recorded this post yet.
        postCount = council.github.posts().length + 1;
        await supersede(id);
      }
    });

    return () => postCount;
  };

  const expectStopped = async (id: number, postCount: number | undefined) => {
    expect(council.github.posts()).toHaveLength(postCount!);
    await expect(council.docket.load(id)).resolves.toMatchObject({ status: 'SUPERSEDED' });
    expect(council.git.remove.mock.calls).toStrictEqual([[council.clonePath]]);
  };

  it('during a CLI call posts nothing more', async () => {
    const id = await council.createCase();
    let postCount: number | undefined;
    council.answers.push(
      twoClaims(),
      async () => {
        await supersede(id);
        postCount = council.github.posts().length;
        return defense(['C1', 'CONCEDED'], ['C2', 'CONCEDED']);
      },
      verdict('Done.')
    );

    await expect(council.orchestrator.run(id)).resolves.toBeUndefined();

    await expectStopped(id, postCount);
    expect(council.calls).toHaveLength(2);
  });

  it.each([
    ['threads', 'C1 (WARNING)', 1],
    ['replies', 'C1: CONCEDED', 2],
  ])('between two published %s posts nothing more', async (_name, text, callCount) => {
    const id = await council.createCase();
    const postCount = supersedeWhenPosting(id, text);
    council.answers.push(
      twoClaims(),
      defense(['C1', 'CONCEDED'], ['C2', 'CONCEDED']),
      verdict('Done.')
    );

    await expect(council.orchestrator.run(id)).resolves.toBeUndefined();

    await expectStopped(id, postCount());
    expect(council.calls).toHaveLength(callCount);
  });

  it('before the final review posts no review', async () => {
    council.config.max_turns = 3;
    const id = await council.createCase();
    const postCount = supersedeWhenPosting(id, 'C1: SUSTAINED');
    council.answers.push(
      claimsAnswer(claim('Only')),
      defense(['C1', 'DEFENDED']),
      evaluation(['C1', 'UPHELD']),
      verdict('It stands.', ['C1', 'SUSTAINED'])
    );

    await expect(council.orchestrator.run(id)).resolves.toBeUndefined();

    await expectStopped(id, postCount());
    expect(council.github.reviews).toStrictEqual([]);
  });
});

describe('a turn saved by another worker meanwhile', () => {
  it('resolves and leaves the other result', async () => {
    const id = await council.createCase();
    let saved: unknown;
    council.answers.push(
      async () => {
        const { file, startLine, title, objection, severity } = claim('Theirs');
        await council.docket.saveTurn(id, {
          turn: 1,
          role: 'PROSECUTOR',
          nextRole: 'ATTORNEY',
          payload: claimsAnswer(claim('Theirs')) as never,
          newClaims: [
            {
              code: 'C1',
              filePath: file,
              startLine,
              endLine: startLine,
              subjectType: 'line',
              severity,
              title,
              objection,
            },
          ],
        });
        saved = await council.docket.load(id);
        return twoClaims();
      },
      // Left over, so that a run that goes on has something to do.
      defense(['C1', 'CONCEDED'])
    );

    await expect(council.orchestrator.run(id)).resolves.toBeUndefined();

    expect(saved).toMatchObject({ currentTurn: 1, claims: [{ title: 'Theirs' }] });
    await expect(council.docket.load(id)).resolves.toStrictEqual(saved);
    expect(council.calls).toHaveLength(1);
    expect(council.github.posts()).toStrictEqual([]);
    expect(council.git.remove.mock.calls).toStrictEqual([[council.clonePath]]);
  });
});

describe('a case that is not run', () => {
  const inStatus = (status: CaseStatus) => () => council.createCase({ status });

  it.each([
    ['RESOLVED_APPROVED', inStatus('RESOLVED_APPROVED')],
    ['RESOLVED_CHANGES_REQUESTED', inStatus('RESOLVED_CHANGES_REQUESTED')],
    ['RESOLVED_COMMENTED', inStatus('RESOLVED_COMMENTED')],
    ['SUPERSEDED', inStatus('SUPERSEDED')],
    ['FAILED_PERMANENT', inStatus('FAILED_PERMANENT')],
    ['an unknown id', () => Promise.resolve(-1)],
  ])('%s is left alone', async (_name, arrange) => {
    const id = await arrange();
    const before = await council.docket.load(id);
    council.answers.push(claimsAnswer(), verdict('Done.'));

    await expect(council.orchestrator.run(id)).resolves.toBeUndefined();

    await expect(council.docket.load(id)).resolves.toStrictEqual(before);
    expect(council.calls).toStrictEqual([]);
    expect(council.github.requests).toStrictEqual([]);
    expect(council.git.checkout).not.toHaveBeenCalled();
  });
});

const unreviewable = new UnreviewableError('the diff is too large to review');

const reviewPosts = () => council.github.posts().filter(({ path }) => path.endsWith('/reviews'));

const notice = (id: number): unknown =>
  expect.stringContaining(noticeText(id, unreviewable.message));

describe('an UnreviewableError', () => {
  it('posts one notice with its message, then rejects with it', async () => {
    const id = await council.createCase();
    council.git.diff.mockRejectedValue(unreviewable);

    await expect(council.orchestrator.run(id)).rejects.toBe(unreviewable);
    await expect(council.orchestrator.run(id)).rejects.toBe(unreviewable);

    expect(council.github.reviews.map(({ body }) => body)).toStrictEqual([notice(id)]);
    expect(reviewPosts().map(({ body }) => body?.event)).toStrictEqual(['COMMENT']);
    await expect(council.docket.load(id)).resolves.toMatchObject({ status: 'IN_PROGRESS' });
    expect(council.git.remove).toHaveBeenCalledTimes(2);
  });

  it('keeps the status of a case that waits for the judge', async () => {
    const id = await council.createCase();
    council.git.diff.mockResolvedValueOnce({ text: '', facts, files: new Map() });
    council.answers.push(unreviewable);

    await expect(council.orchestrator.run(id)).rejects.toBe(unreviewable);

    expect(council.github.reviews.map(({ body }) => body)).toStrictEqual([notice(id)]);
    await expect(council.docket.load(id)).resolves.toMatchObject({ status: 'AWAITING_JUDGE' });
  });
});

describe('any other permanent error', () => {
  it('posts nothing and rejects', async () => {
    const id = await council.createCase();
    const failure = new Error('fatal: not a git repository: /tmp/pr-council/1');
    council.git.diff.mockRejectedValue(failure);

    await expect(council.orchestrator.run(id)).rejects.toBe(failure);

    expect(council.github.posts()).toStrictEqual([]);
    expect(council.git.remove.mock.calls).toStrictEqual([[council.clonePath]]);
  });
});

describe('a notice that hits a rate limit', () => {
  it('rejects with the RetryableError, with the original error logged', async () => {
    const id = await council.createCase();
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    council.git.diff.mockRejectedValue(unreviewable);
    council.github.refuse(429);

    await expect(council.orchestrator.run(id)).rejects.toThrow(RetryableError);

    expect(log.mock.calls).toStrictEqual([
      [expect.stringContaining(unreviewable.message), unreviewable.stack],
    ]);
    expect(council.github.reviews).toStrictEqual([]);
    expect(council.git.remove.mock.calls).toStrictEqual([[council.clonePath]]);
    log.mockRestore();
  });
});

describe('a second run after a notice', () => {
  it('posts the real review', async () => {
    const id = await council.createCase();
    council.git.diff.mockRejectedValueOnce(unreviewable);
    council.answers.push(claimsAnswer(), verdict('Fine now.'));
    await expect(council.orchestrator.run(id)).rejects.toBe(unreviewable);

    await council.orchestrator.run(id);

    expect(council.github.reviews.map(({ body }) => body)).toStrictEqual([
      notice(id),
      expect.stringContaining('Fine now.'),
    ]);
    await expect(council.docket.load(id)).resolves.toMatchObject({ status: 'RESOLVED_APPROVED' });
  });
});

describe('a case superseded before the notice', () => {
  it('posts nothing and resolves', async () => {
    const id = await council.createCase();
    council.git.diff.mockImplementation(async () => {
      await supersede(id);
      throw unreviewable;
    });

    await expect(council.orchestrator.run(id)).resolves.toBeUndefined();

    expect(council.github.posts()).toStrictEqual([]);
    await expect(council.docket.load(id)).resolves.toMatchObject({ status: 'SUPERSEDED' });
    expect(council.git.remove.mock.calls).toStrictEqual([[council.clonePath]]);
  });
});
