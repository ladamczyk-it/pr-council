import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';

import { RetryableError } from '#src/common/retryable-error.js';

import { createOctokit } from './create-octokit.js';
import { GitHubError } from './github-error.js';
import { GitHubService } from './github.service.js';

import { fakeGitHub } from '../../test/helpers/fakeGitHub.js';

const councilCase = {
  id: 12,
  createdAt: new Date(1766480000000),
  repo: 'acme/shop',
  prNumber: 7,
  headSha: 'a'.repeat(40),
};
const claim = { code: 'C1', githubRootCommentId: 500n, githubThreadId: 'thread-500' };
const marker = '<!-- pr-council:case=12-1766480000000:claim=C1:turn=2 -->';
const rootComment = { fullDatabaseId: '500', body: 'The claim.', viewerDidAuthor: true };

let github: ReturnType<typeof fakeGitHub>;
let service: GitHubService;

beforeEach(() => {
  github = fakeGitHub();
  github.threads.push({ id: 'thread-500', comments: [{ ...rootComment }] });
  service = new GitHubService(createOctokit({ GITHUB_TOKEN: 'test-token' }));
});

afterEach(() => {
  github.restore();
  jest.restoreAllMocks();
});

const spyOnWarn = () => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

describe('reply', () => {
  it('posts to the replies of the root comment, sanitized and marked', async () => {
    await service.reply(councilCase, claim, 2, 'Ask @octocat.');

    expect(github.posts()).toStrictEqual([
      {
        method: 'POST',
        path: '/repos/acme/shop/pulls/7/comments/500/replies',
        body: { body: `Ask @\u200Boctocat.\n\n${marker}` },
      },
    ]);
  });
});

describe('reply called again', () => {
  it('posts nothing for the same case, claim and turn', async () => {
    await service.reply(councilCase, claim, 2, 'Rebuttal.');

    await service.reply(councilCase, claim, 2, 'Rebuttal.');

    expect(github.posts()).toHaveLength(1);
  });
});

describe('reply in a thread of another case or author', () => {
  it('posts the same claim and turn of another case in the same thread', async () => {
    await service.reply(councilCase, claim, 2, 'Rebuttal.');

    await service.reply({ ...councilCase, id: 13 }, claim, 2, 'Follow-up.');

    expect(github.threads).toHaveLength(1);
    expect(github.threads[0].comments.map(({ body }) => body)).toStrictEqual([
      'The claim.',
      `Rebuttal.\n\n${marker}`,
      'Follow-up.\n\n<!-- pr-council:case=13-1766480000000:claim=C1:turn=2 -->',
    ]);
  });

  it('replies to a root comment another user wrote', async () => {
    github.threads[0].comments[0].viewerDidAuthor = false;

    await service.reply(councilCase, claim, 2, 'Rebuttal.');

    expect(github.posts()).toMatchObject([
      { path: '/repos/acme/shop/pulls/7/comments/500/replies' },
    ]);
  });
});

describe('reply to a deleted comment', () => {
  it('warns and posts nothing when the thread is not listed', async () => {
    const warn = spyOnWarn();
    github.threads.length = 0;

    await expect(service.reply(councilCase, claim, 2, 'Rebuttal.')).resolves.toBeUndefined();

    expect(github.posts()).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('reply to a thread without its root comment', () => {
  it('warns and posts nothing', async () => {
    const warn = spyOnWarn();
    github.threads[0].comments = [{ ...rootComment, fullDatabaseId: '501' }];

    await expect(service.reply(councilCase, claim, 2, 'Rebuttal.')).resolves.toBeUndefined();

    expect(github.posts()).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('reply refused with a 404', () => {
  it('warns when the root comment was deleted meanwhile', async () => {
    const warn = spyOnWarn();
    github.refuse(404, () => (github.threads.length = 0));

    await expect(service.reply(councilCase, claim, 2, 'Rebuttal.')).resolves.toBeUndefined();

    expect(github.posts()).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('reply refused', () => {
  it('throws after a 404 with the root comment still listed', async () => {
    github.refuse(404);

    await expect(service.reply(councilCase, claim, 2, 'Rebuttal.')).rejects.toThrow(GitHubError);
  });

  it.each([
    [403, GitHubError],
    [500, RetryableError],
  ])('throws the sorted error after a %i', async (status, errorClass) => {
    github.refuse(status);

    await expect(service.reply(councilCase, claim, 2, 'Rebuttal.')).rejects.toThrow(errorClass);
  });
});

describe('reply for a claim without a thread', () => {
  it.each(['githubRootCommentId', 'githubThreadId'])(
    'throws before any request when %s is null',
    async (field) => {
      await expect(
        service.reply(councilCase, { ...claim, [field]: null }, 2, 'Rebuttal.')
      ).rejects.toThrow('claim C1 has no review thread');

      expect(github.requests).toHaveLength(0);
    }
  );
});

describe('reply after a successful post', () => {
  it.each([
    ['an empty body', ''],
    ['no id', '{}'],
  ])('asks for a retry after a success answer with %s', async (_name, text) => {
    github.answerPost(text, true);

    await expect(service.reply(councilCase, claim, 2, 'Rebuttal.')).rejects.toThrow(RetryableError);
  });
});
