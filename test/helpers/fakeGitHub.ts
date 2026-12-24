import { createHmac, generateKeyPairSync } from 'node:crypto';

import { jest } from '@jest/globals';

/** A GitHub App login with a throwaway key. */
export const appEnv = {
  GITHUB_APP_ID: '123',
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  }).privateKey,
  GITHUB_APP_INSTALLATION_ID: '456',
  GITHUB_WEBHOOK_SECRET: 'webhook-secret',
  // Empty, so that a developer's .env can't change e2e results.
  TARGET_EVENTS: '',
};

/** The `x-hub-signature-256` header GitHub sends with this body. */
export const sign = (body: string, secret = appEnv.GITHUB_WEBHOOK_SECRET): string =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

export const isTokenPath = (path: string): boolean => path.endsWith('/access_tokens');

export interface FakeComment {
  fullDatabaseId: string;
  body: string;
  viewerDidAuthor: boolean;
}

export interface FakeThread {
  id: string;
  comments: FakeComment[];
}

export const councilCase = {
  id: 12,
  createdAt: new Date(1766480000000),
  repo: 'acme/shop',
  prNumber: 7,
  headSha: 'a'.repeat(40),
};

interface RecordedRequest {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

/** `unanswered` is a request that never ends. */
type FakeAnswer = Response | 'unanswered';

const json = (body: string, status = 200): Response =>
  new Response(body, { status, headers: { 'content-type': 'application/json' } });

export const refusal = (status: number): Response => json('{"message":"Refused"}', status);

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
  const reviews: FakeComment[] = [];
  const requests: RecordedRequest[] = [];
  const tokenRequests: RecordedRequest[] = [];
  /** Given to the next posts, in order, in place of the usual answer. */
  const postAnswers: { response: Response; isStored: boolean; meanwhile?: () => void }[] = [];
  /** Given to the next GraphQL requests, in order, in place of the usual answer. */
  const graphqlAnswers: Response[] = [];
  /** Given to the next token requests, in order, in place of a new token. */
  const tokenAnswers: FakeAnswer[] = [];
  /** Given to the next permission requests, in order, in place of `permission`. */
  const permissionAnswers: FakeAnswer[] = [];
  let tokenCount = 0;
  const github = {
    graphqlAnswers,
    tokenAnswers,
    permissionAnswers,
    /** What every user may do in the repository. */
    permission: 'write' as string | undefined,
    threads,
    reviews,
    /** Whether the App opened the pull request. */
    isOwnPullRequest: false,
    /** Every request but those for a token, which are in `tokenRequests`. */
    requests,
    tokenRequests,
    postAnswers,
    nextCommentId: 1000n,
    posts: () => requests.filter(({ path }) => path !== '/graphql'),
    /** `meanwhile` is what happens on GitHub while the post is being refused. */
    refuse: (status: number, meanwhile?: () => void) =>
      postAnswers.push({
        response: refusal(status),
        isStored: false,
        meanwhile,
      }),
    /** A success answer with this text; `isStored` says whether the comment was created. */
    answerPost: (text: string, isStored: boolean) =>
      postAnswers.push({ response: json(text, 201), isStored }),
    /** A GraphQL error of this type, as GitHub sends it: status 200. */
    failGraphql: (type?: string) =>
      graphqlAnswers.push(json(JSON.stringify({ errors: [{ type, message: 'Refused' }] }))),
    restore: () => {
      globalThis.fetch = realFetch;
    },
  };

  const commentPage = (comments: FakeComment[], cursor?: string) => page(comments, cursor);

  const graphql = (query: string, { threadId, cursor }: { threadId?: string; cursor?: string }) => {
    if (query.includes('reviews(')) {
      const pullRequest = {
        viewerDidAuthor: github.isOwnPullRequest,
        reviews: page(reviews, cursor),
      };

      return { repository: { pullRequest } };
    }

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

  const answerGraphql = ({ query, variables }: { query: string; variables: object }) => {
    const mutation = /^mutation\b[^{]*\{\s*(\w+)/.exec(query)?.[1];
    const data = mutation
      ? { [mutation]: { thread: { id: (variables as { threadId: string }).threadId } } }
      : graphql(query, variables);

    return graphqlAnswers.shift() ?? json(JSON.stringify({ data }));
  };

  // Each request gets a new token: `ghs_1`, `ghs_2` and so on.
  const installationToken = (): Response =>
    json(
      JSON.stringify({
        token: `ghs_${++tokenCount}`,
        expires_at: '2999-01-01T00:00:00Z',
        permissions: {},
      }),
      201
    );

  const answer = ({ method, path, body }: RecordedRequest): FakeAnswer => {
    if (method === 'POST' && path === '/graphql') {
      return answerGraphql(body as { query: string; variables: object });
    }

    if (method === 'POST' && isTokenPath(path)) {
      return tokenAnswers.shift() ?? installationToken();
    }

    if (method === 'POST' && /\/pulls\/\d+\/comments$/.test(path)) {
      return postComment(body?.body as string);
    }

    if (method === 'GET' && /\/collaborators\/[^/]+\/permission$/.test(path)) {
      return permissionAnswers.shift() ?? json(JSON.stringify({ permission: github.permission }));
    }

    const rootId = /\/pulls\/\d+\/comments\/(\d+)\/replies$/.exec(path)?.[1];

    if (method === 'POST' && rootId) {
      return postReply(rootId, body?.body as string);
    }

    if (method === 'POST' && /\/pulls\/\d+\/reviews$/.test(path)) {
      return post((id) => reviews.push(ownComment(id, body?.body as string)));
    }

    throw new Error(`fakeGitHub has no answer for ${method} ${path}`);
  };

  globalThis.fetch = jest.fn<typeof fetch>((input, init) => {
    const request: RecordedRequest = {
      method: init?.method ?? 'GET',
      path: new URL(input as string).pathname,
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    };
    (isTokenPath(request.path) ? tokenRequests : requests).push(request);

    const response = answer(request);

    return response === 'unanswered'
      ? new Promise<Response>(() => undefined)
      : Promise.resolve(response);
  });

  return github;
};
