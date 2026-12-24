import { RetryableError } from '#src/common/retryable-error.js';

import { createOctokit } from './create-octokit.js';
import { GitHubError } from './github-error.js';
import { GitHubService } from './github.service.js';

import { councilCase, fakeGitHub } from '../../test/helpers/fakeGitHub.js';

const events = ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'] as const;
const marker = '<!-- pr-council:case=12-1766480000000:final -->';

let github: ReturnType<typeof fakeGitHub>;
let service: GitHubService;

beforeEach(() => {
  github = fakeGitHub();
  service = new GitHubService(createOctokit({ GITHUB_TOKEN: 'test-token' }));
});

afterEach(() => {
  github.restore();
});

describe("submitReview on another author's pull request", () => {
  it.each(events)('sends %s as it is, on the head commit', async (event) => {
    await service.submitReview(councilCase, event, 'Case 12');

    expect(github.posts()).toStrictEqual([
      {
        method: 'POST',
        path: '/repos/acme/shop/pulls/7/reviews',
        body: { event, commit_id: 'a'.repeat(40), body: expect.stringContaining('Case 12') },
      },
    ]);
  });
});

describe('submitReview on our own pull request', () => {
  it.each(events)('sends %s as COMMENT with the same body', async (event) => {
    github.isOwnPullRequest = true;

    await service.submitReview(councilCase, event, 'Case 12');

    expect(github.posts().map(({ body }) => body)).toStrictEqual([
      { event: 'COMMENT', commit_id: 'a'.repeat(40), body: `Case 12\n\n${marker}` },
    ]);
  });
});

describe('submitReview body', () => {
  it('sanitizes it and ends with the final marker of the case', async () => {
    await service.submitReview(councilCase, 'COMMENT', 'Ask @octocat.');

    expect(github.posts()[0].body?.body).toBe(`Ask @\u200Boctocat.\n\n${marker}`);
  });
});

describe('submitReview result', () => {
  it('is the id of the review, exact above the safe integers', async () => {
    github.nextCommentId = 9007199254740993n;

    await expect(service.submitReview(councilCase, 'COMMENT', 'Case 12')).resolves.toBe(
      9007199254740993n
    );
  });
});

const otherReview = (index: number) => ({
  fullDatabaseId: String(index + 1),
  body: 'Looks fine.',
  viewerDidAuthor: false,
});

describe('submitReview called again', () => {
  it.each([
    ['on the first page', 0, 'COMMENTED'],
    ['on page 2', 100, 'COMMENTED'],
    ['dismissed', 0, 'DISMISSED'],
  ])('posts nothing and returns the same id when the review is %s', async (_name, older, state) => {
    github.reviews.push(...Array.from({ length: older }, (_, index) => otherReview(index)));
    const first = await service.submitReview(councilCase, 'APPROVE', 'Case 12');
    Object.assign(github.reviews[older], { state });

    await expect(service.submitReview(councilCase, 'APPROVE', 'Case 12')).resolves.toBe(first);

    expect(github.posts()).toHaveLength(1);
  });
});

describe('submitReview beside other reviews', () => {
  it.each([
    ['one with the same marker by another user', marker, false],
    ['our own review of another case', marker.replace('case=12-', 'case=13-'), true],
  ])('ignores %s', async (_name, lastLine, viewerDidAuthor) => {
    github.reviews.push({ fullDatabaseId: '1', body: `Old.\n\n${lastLine}`, viewerDidAuthor });

    await expect(service.submitReview(councilCase, 'COMMENT', 'Case 12')).resolves.toBe(1000n);

    expect(github.posts()).toHaveLength(1);
  });
});

describe('submitReview refused', () => {
  it.each([
    [422, GitHubError],
    [500, RetryableError],
  ])('throws the sorted error after one post refused with a %i', async (status, errorClass) => {
    github.refuse(status);

    await expect(service.submitReview(councilCase, 'APPROVE', 'Case 12')).rejects.toThrow(
      errorClass
    );

    expect(github.posts()).toHaveLength(1);
  });
});

describe('submitReview after a successful post', () => {
  it.each([
    ['an empty body', ''],
    ['no id', '{}'],
  ])('asks for a retry after a success answer with %s', async (_name, text) => {
    github.answerPost(text, true);

    await expect(service.submitReview(councilCase, 'COMMENT', 'Case 12')).rejects.toThrow(
      RetryableError
    );
  });

  it('asks for a retry when the new review is not listed, without posting again', async () => {
    github.answerPost('{"id":1000}', false);

    await expect(service.submitReview(councilCase, 'COMMENT', 'Case 12')).rejects.toThrow(
      RetryableError
    );

    expect(github.posts()).toHaveLength(1);
  });
});

describe('submitReview for an unreviewable pull request', () => {
  const submit = (purpose?: 'unreviewable') =>
    service.submitReview(councilCase, 'COMMENT', 'Case 12', purpose);

  it('ends with the unreviewable marker and posts nothing on a repeat', async () => {
    const first = await submit('unreviewable');

    await expect(submit('unreviewable')).resolves.toBe(first);

    expect(github.posts().map(({ body }) => body?.body)).toStrictEqual([
      `Case 12\n\n${marker.replace(':final', ':unreviewable')}`,
    ]);
  });

  it('does not stand in for the final review', async () => {
    const unreviewable = await submit('unreviewable');

    const final = await submit();

    expect(final).not.toBe(unreviewable);
    expect(github.posts().map(({ body }) => body?.body)).toStrictEqual([
      `Case 12\n\n${marker.replace(':final', ':unreviewable')}`,
      `Case 12\n\n${marker}`,
    ]);
    await expect(submit()).resolves.toBe(final);
  });
});
