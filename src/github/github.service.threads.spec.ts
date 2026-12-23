import { RetryableError } from '#src/common/retryable-error.js';

import { PrismaService } from '#src/prisma/prisma.service.js';

import { createOctokit } from './create-octokit.js';
import { GitHubError } from './github-error.js';
import { GitHubService } from './github.service.js';

import { fakeGitHub } from '../../test/helpers/fakeGitHub.js';

const headSha = 'a'.repeat(40);
const councilCase = {
  id: 12,
  createdAt: new Date(1766480000000),
  repo: 'acme/shop',
  prNumber: 7,
  headSha,
};
const claim = {
  code: 'C1',
  severity: 'BLOCKER',
  title: 'Total is wrong',
  objection: 'The sum skips the last item.',
  startLine: 10,
  endLine: 10,
};
const lineAnchor = { type: 'line' as const, path: 'src/a.ts', startLine: 10, endLine: 10 };

let github: ReturnType<typeof fakeGitHub>;
let service: GitHubService;

beforeEach(() => {
  github = fakeGitHub();
  service = new GitHubService(createOctokit({ GITHUB_TOKEN: 'test-token' }));
});

afterEach(() => {
  github.restore();
});

describe('openThread request', () => {
  it('posts a one-line anchor on the right side', async () => {
    await service.openThread(councilCase, claim, lineAnchor);

    expect(github.posts()).toStrictEqual([
      {
        method: 'POST',
        path: '/repos/acme/shop/pulls/7/comments',
        body: {
          body: expect.any(String),
          commit_id: headSha,
          path: 'src/a.ts',
          line: 10,
          side: 'RIGHT',
        },
      },
    ]);
  });

  it('posts a range with its first line', async () => {
    await service.openThread(councilCase, claim, { ...lineAnchor, endLine: 12 });

    expect(github.posts()[0].body).toStrictEqual({
      body: expect.any(String),
      commit_id: headSha,
      path: 'src/a.ts',
      start_line: 10,
      start_side: 'RIGHT',
      line: 12,
      side: 'RIGHT',
    });
  });

  it('posts a file anchor without any line field', async () => {
    await service.openThread(councilCase, claim, { type: 'file', path: 'src/a.ts' });

    expect(github.posts()[0].body).toStrictEqual({
      body: expect.any(String),
      commit_id: headSha,
      path: 'src/a.ts',
      subject_type: 'file',
    });
  });
});

const otherThreads = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `other-${index}`,
    comments: [{ fullDatabaseId: String(index + 1), body: 'Looks fine.', viewerDidAuthor: false }],
  }));

describe('openThread result', () => {
  it.each([
    ['on page 1', 0],
    ['on page 2', 100],
  ])('returns the exact comment id and its thread %s', async (_name, earlierThreads) => {
    github.threads.push(...otherThreads(earlierThreads));
    github.nextCommentId = 9007199254740993n;

    await expect(service.openThread(councilCase, claim, lineAnchor)).resolves.toStrictEqual({
      rootCommentId: 9007199254740993n,
      threadId: 'thread-9007199254740993',
    });
  });
});

const marker = '<!-- pr-council:case=12-1766480000000:claim=C1:turn=1 -->';
const postedBody = (post = 0) => github.posts()[post].body?.body as string;

describe('openThread body', () => {
  it('starts with the claim on one line and ends with the marker', async () => {
    await service.openThread(councilCase, { ...claim, title: 'Total\nis  wrong' }, lineAnchor);

    expect(postedBody()).toBe(
      `**C1 (BLOCKER): Total is wrong**\n\nThe sum skips the last item.\n\n${marker}`
    );
  });

  it('defuses a mention in the objection', async () => {
    await service.openThread(councilCase, { ...claim, objection: 'Ask @octocat.' }, lineAnchor);

    expect(postedBody()).toContain('Ask @\u200Boctocat.');
  });
});

const rangeClaim = { ...claim, startLine: 10, endLine: 12 };
const rangeAnchor = { ...lineAnchor, endLine: 12 };

describe('openThread refused anchor', () => {
  it('posts one file comment with the same marker and the lines', async () => {
    github.refuse(422);

    await expect(service.openThread(councilCase, rangeClaim, rangeAnchor)).resolves.toStrictEqual({
      rootCommentId: 1000n,
      threadId: 'thread-1000',
    });

    expect(github.posts()).toHaveLength(2);
    expect(github.posts()[1].body).toStrictEqual({
      body: `**C1 (BLOCKER): Total is wrong**\n\nLines 10-12\n\nThe sum skips the last item.\n\n${marker}`,
      commit_id: headSha,
      path: 'src/a.ts',
      subject_type: 'file',
    });
  });
});

describe('openThread file anchor lines', () => {
  const fileAnchor = { type: 'file' as const, path: 'src/a.ts' };

  it('names the one line of the claim', async () => {
    await service.openThread(councilCase, claim, fileAnchor);

    expect(postedBody()).toBe(
      `**C1 (BLOCKER): Total is wrong**\n\nLine 10\n\nThe sum skips the last item.\n\n${marker}`
    );
  });

  it('names no line for a claim without lines', async () => {
    await service.openThread(councilCase, { ...claim, startLine: null, endLine: null }, fileAnchor);

    expect(postedBody()).toBe(
      `**C1 (BLOCKER): Total is wrong**\n\nThe sum skips the last item.\n\n${marker}`
    );
  });
});

describe('openThread refused post', () => {
  it('gives up when the file comment is refused too', async () => {
    github.refuse(422);
    github.refuse(422);

    await expect(service.openThread(councilCase, claim, lineAnchor)).rejects.toThrow(GitHubError);
    expect(github.posts()).toHaveLength(2);
  });

  it('does not post a refused file anchor again', async () => {
    github.refuse(422);
    const fileAnchor = { type: 'file' as const, path: 'src/a.ts' };

    await expect(service.openThread(councilCase, claim, fileAnchor)).rejects.toThrow(GitHubError);
    expect(github.posts()).toHaveLength(1);
  });

  it('does not fall back after a 500', async () => {
    github.refuse(500);

    await expect(service.openThread(councilCase, claim, lineAnchor)).rejects.toThrow(
      RetryableError
    );
    expect(github.posts()).toHaveLength(1);
  });
});

describe('openThread called again', () => {
  const newIds = { rootCommentId: 1000n, threadId: 'thread-1000' };
  const ownReply = (id: number) => ({
    fullDatabaseId: String(id),
    body: 'A reply.',
    viewerDidAuthor: true,
  });

  it.each<[string, () => void]>([
    ['for a line comment', () => undefined],
    ['for a fallback comment', () => github.refuse(422)],
    ['with the thread on page 2', () => github.threads.push(...otherThreads(100))],
  ])('posts nothing and returns the same ids %s', async (_name, arrange) => {
    arrange();
    await expect(service.openThread(councilCase, claim, lineAnchor)).resolves.toStrictEqual(newIds);
    const posts = github.posts().length;

    await expect(service.openThread(councilCase, claim, lineAnchor)).resolves.toStrictEqual(newIds);

    expect(github.posts()).toHaveLength(posts);
  });

  it('ignores whitespace after the marker', async () => {
    await service.openThread(councilCase, claim, lineAnchor);
    github.threads[0].comments[0].body += ' \r\n\n';

    await expect(service.openThread(councilCase, claim, lineAnchor)).resolves.toStrictEqual(newIds);

    expect(github.posts()).toHaveLength(1);
  });

  it('finds its comment behind 100 others in the thread', async () => {
    await service.openThread(councilCase, claim, lineAnchor);
    github.threads[0].comments.unshift(...Array.from({ length: 100 }, (_, i) => ownReply(i + 1)));

    await expect(service.openThread(councilCase, claim, lineAnchor)).resolves.toStrictEqual(newIds);

    expect(github.posts()).toHaveLength(1);
  });
});

describe('openThread with a marker that does not count', () => {
  it.each([
    ['another user wrote it', `Copied.\n\n${marker}`, false],
    ['our comment only quotes it', `You wrote:\n\n> ${marker}`, true],
  ])('posts when %s', async (_name, body, viewerDidAuthor) => {
    const comments = [{ fullDatabaseId: '1', body, viewerDidAuthor }];
    github.threads.push({ id: 'other', comments });

    await expect(service.openThread(councilCase, claim, lineAnchor)).resolves.toStrictEqual({
      rootCommentId: 1000n,
      threadId: 'thread-1000',
    });
    expect(github.posts()).toHaveLength(1);
  });
});

describe('openThread marker identity', () => {
  it('ignores the marker of an earlier case with the same id', async () => {
    await service.openThread(councilCase, claim, lineAnchor);
    const recreated = { ...councilCase, createdAt: new Date(1766480000001) };

    await expect(service.openThread(recreated, claim, lineAnchor)).resolves.toMatchObject({
      rootCommentId: 1001n,
    });
    expect(github.posts()).toHaveLength(2);
  });

  it('is the same for a case read again from the database', async () => {
    const prisma = new PrismaService();
    const data = {
      repo: 'acme/shop',
      prNumber: 7,
      baseSha: 'b'.repeat(40),
      headSha,
      headRef: 'feature',
      prTitle: 'Title',
    };

    try {
      const saved = await prisma.case.create({ data });
      await service.openThread(saved, claim, lineAnchor);
      const read = await prisma.case.findUniqueOrThrow({ where: { id: saved.id } });

      await service.openThread(read, claim, lineAnchor);

      expect(github.posts()).toHaveLength(1);
      expect(postedBody().split('\n').at(-1)).toBe(
        `<!-- pr-council:case=${saved.id}-${saved.createdAt.getTime()}:claim=C1:turn=1 -->`
      );
    } finally {
      await prisma.$disconnect();
    }
  });
});

describe('openThread after a successful post', () => {
  it('asks for a retry when the new comment is not listed yet', async () => {
    github.answerPost('{"id":5}', false);

    await expect(service.openThread(councilCase, claim, lineAnchor)).rejects.toThrow(
      RetryableError
    );
  });

  it.each([
    ['an empty body', ''],
    ['no id', '{}'],
  ])('asks for a retry after a success answer with %s', async (_name, text) => {
    github.answerPost(text, true);

    await expect(service.openThread(councilCase, claim, lineAnchor)).rejects.toThrow(
      RetryableError
    );
  });
});

describe('openThread listing', () => {
  it('asks for the threads of the case pull request', async () => {
    await service.openThread(councilCase, claim, lineAnchor);

    expect(github.requests[0].body?.variables).toStrictEqual({
      owner: 'acme',
      name: 'shop',
      number: 7,
    });
  });

  it('asks for a retry when the listing comes back empty', async () => {
    globalThis.fetch = () => Promise.resolve(new Response('', { status: 200 }));

    await expect(service.openThread(councilCase, claim, lineAnchor)).rejects.toThrow(
      RetryableError
    );
  });
});
