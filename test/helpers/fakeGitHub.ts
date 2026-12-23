import { jest } from '@jest/globals';

export interface FakeComment {
  fullDatabaseId: string;
  body: string;
  viewerDidAuthor: boolean;
}

export interface FakeThread {
  id: string;
  comments: FakeComment[];
}

interface RecordedRequest {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

const json = (body: string, status = 200): Response =>
  new Response(body, { status, headers: { 'content-type': 'application/json' } });

// The cursor is the index of the next node.
const page = <Node>(nodes: Node[], cursor?: string) => {
  const start = Number(cursor ?? 0);
  const end = start + 100;

  return {
    pageInfo: { hasNextPage: end < nodes.length, endCursor: String(end) },
    nodes: nodes.slice(start, end),
  };
};

export const fakeGitHub = () => {
  const realFetch = globalThis.fetch;
  const threads: FakeThread[] = [];
  const reviews: unknown[] = [];
  const requests: RecordedRequest[] = [];
  /** Given to the next posts, in order, in place of the usual answer. */
  const postAnswers: { response: Response; isStored: boolean; meanwhile?: () => void }[] = [];
  const github = {
    threads,
    reviews,
    requests,
    postAnswers,
    nextCommentId: 1000n,
    posts: () => requests.filter(({ path }) => path !== '/graphql' && !path.endsWith('/reviews')),
    /** `meanwhile` is what happens on GitHub while the post is being refused. */
    refuse: (status: number, meanwhile?: () => void) =>
      postAnswers.push({
        response: json('{"message":"Refused"}', status),
        isStored: false,
        meanwhile,
      }),
    /** A success answer with this text; `isStored` says whether the comment was created. */
    answerPost: (text: string, isStored: boolean) =>
      postAnswers.push({ response: json(text, 201), isStored }),
    restore: () => {
      globalThis.fetch = realFetch;
    },
  };

  const commentPage = (comments: FakeComment[], cursor?: string) => page(comments, cursor);

  const graphql = ({ threadId, cursor }: { threadId?: string; cursor?: string }) => {
    if (threadId) {
      const thread = threads.find(({ id }) => id === threadId);

      return { node: { comments: commentPage(thread?.comments ?? [], cursor) } };
    }

    const { pageInfo, nodes } = page(threads, cursor);
    const reviewThreads = {
      pageInfo,
      nodes: nodes.map(({ id, comments }) => ({ id, comments: commentPage(comments) })),
    };

    return { repository: { pullRequest: { reviewThreads } } };
  };

  // `store` puts the new comment where the request says; it is not run for a refused post.
  const post = (store: (id: bigint) => void): Response => {
    const override = postAnswers.shift();
    override?.meanwhile?.();

    if (override && !override.isStored) {
      return override.response;
    }

    const id = github.nextCommentId++;
    store(id);

    // Written by hand: JSON.stringify takes no bigint, and a number would round it.
    return override?.response ?? json(`{"id":${id}}`, 201);
  };

  const ownComment = (id: bigint, body: string): FakeComment => ({
    fullDatabaseId: String(id),
    body,
    viewerDidAuthor: true,
  });

  const postComment = (body: string): Response =>
    post((id) => threads.push({ id: `thread-${id}`, comments: [ownComment(id, body)] }));

  const postReply = (rootId: string, body: string): Response => {
    const thread = threads.find(({ comments }) =>
      comments.some(({ fullDatabaseId }) => fullDatabaseId === rootId)
    );

    return thread
      ? post((id) => thread.comments.push(ownComment(id, body)))
      : json('{"message":"Not Found"}', 404);
  };

  const answer = ({ method, path, body }: RecordedRequest): Response => {
    if (method === 'POST' && path === '/graphql') {
      return json(JSON.stringify({ data: graphql(body?.variables as object) }));
    }

    if (method === 'POST' && /\/pulls\/\d+\/comments$/.test(path)) {
      return postComment(body?.body as string);
    }

    const rootId = /\/pulls\/\d+\/comments\/(\d+)\/replies$/.exec(path)?.[1];

    if (method === 'POST' && rootId) {
      return postReply(rootId, body?.body as string);
    }

    if (method === 'GET' && path.endsWith('/reviews')) {
      return json(JSON.stringify(reviews));
    }

    throw new Error(`fakeGitHub has no answer for ${method} ${path}`);
  };

  globalThis.fetch = jest.fn<typeof fetch>((input, init) => {
    const request: RecordedRequest = {
      method: init?.method ?? 'GET',
      path: new URL(input as string).pathname,
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    };
    requests.push(request);

    return Promise.resolve(answer(request));
  });

  return github;
};
