import { Injectable, Logger } from '@nestjs/common';
import { Octokit } from '@octokit/rest';

import { RetryableError } from '#src/common/retryable-error.js';

import { buildBody } from './comment-body.js';
import { GitHubError, toCouncilError } from './github-error.js';

import type { Case, Claim } from '#generated/prisma/client.js';

type CouncilCase = Pick<Case, 'id' | 'createdAt' | 'repo' | 'prNumber' | 'headSha'>;
type Anchor =
  | { type: 'line'; path: string; startLine: number; endLine: number }
  | { type: 'file'; path: string };

const lineFields = ({ startLine, endLine }: Extract<Anchor, { type: 'line' }>) => ({
  ...(startLine !== endLine && { start_line: startLine, start_side: 'RIGHT' as const }),
  line: endLine,
  side: 'RIGHT' as const,
});

interface ThreadComment {
  fullDatabaseId: string;
  body: string;
  viewerDidAuthor: boolean;
}

interface Page<Node> {
  pageInfo: { hasNextPage: boolean; endCursor: string };
  nodes: Node[];
}

interface ListedThread {
  id: string;
  comments: Page<ThreadComment>;
}

const commentFields = `pageInfo { hasNextPage endCursor }
  nodes { fullDatabaseId body viewerDidAuthor }`;

const threadsQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id comments(first: 100) { ${commentFields} } }
      }
    }
  }
}`;

const commentsQuery = `query ($threadId: ID!, $cursor: String) {
  node(id: $threadId) {
    ... on PullRequestReviewThread { comments(first: 100, after: $cursor) { ${commentFields} } }
  }
}`;

const reviewsQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      viewerDidAuthor
      reviews(first: 100, after: $cursor) { ${commentFields} }
    }
  }
}`;

type ThreadClaim = Pick<
  Claim,
  'code' | 'severity' | 'title' | 'objection' | 'startLine' | 'endLine'
>;

type ReplyClaim = Pick<Claim, 'code' | 'githubRootCommentId' | 'githubThreadId'>;

type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

// Only a file comment needs it: a line comment shows its lines by itself.
const lineNote = (anchor: Anchor, { startLine, endLine }: ThreadClaim): string[] => {
  if (anchor.type === 'line' || startLine === null) {
    return [];
  }

  const lastLine = endLine ?? startLine;

  return [startLine === lastLine ? `Line ${startLine}` : `Lines ${startLine}-${lastLine}`];
};

const markerFor = ({ id, createdAt }: CouncilCase, code: string, turn: number): string =>
  `<!-- pr-council:case=${id}-${createdAt.getTime()}:claim=${code}:turn=${turn} -->`;

const finalMarkerFor = ({ id, createdAt }: CouncilCase): string =>
  `<!-- pr-council:case=${id}-${createdAt.getTime()}:final -->`;

const isMarked =
  (marker: string) =>
  ({ viewerDidAuthor, body }: ThreadComment): boolean =>
    viewerDidAuthor && body.trimEnd().split('\n').at(-1) === marker;

const isComment =
  (commentId: bigint | null) =>
  ({ fullDatabaseId }: ThreadComment): boolean =>
    BigInt(fullDatabaseId) === commentId;

interface OpenedThread {
  rootCommentId: bigint;
  threadId: string;
}

@Injectable()
export class GitHubService {
  private readonly logger = new Logger(GitHubService.name);

  constructor(private readonly octokit: Octokit) {}

  async openThread(
    councilCase: CouncilCase,
    claim: ThreadClaim,
    anchor: Anchor
  ): Promise<OpenedThread> {
    const marker = markerFor(councilCase, claim.code, 1);
    const title = `**${claim.code} (${claim.severity}): ${claim.title.replace(/\s+/g, ' ')}**`;
    const post = (at: Anchor) =>
      this.postComment(
        councilCase,
        at,
        buildBody([title, ...lineNote(at, claim), claim.objection].join('\n\n'), marker)
      );

    const existing = await this.findMarked(councilCase, marker);

    if (existing) {
      return existing;
    }

    try {
      await post(anchor);
    } catch (error) {
      const isRefusedAnchor = error instanceof GitHubError && error.reason === 'invalid';

      if (!isRefusedAnchor || anchor.type !== 'line') {
        throw error;
      }

      this.logger.warn(`${error.message}; posting ${claim.code} on the file instead`);
      await post({ type: 'file', path: anchor.path });
    }

    const posted = await this.findMarked(councilCase, marker);

    if (!posted) {
      throw new RetryableError('the new review comment is not listed yet');
    }

    return posted;
  }

  async reply(
    councilCase: CouncilCase,
    claim: ReplyClaim,
    turn: number,
    body: string
  ): Promise<void> {
    if (claim.githubRootCommentId === null || claim.githubThreadId === null) {
      throw new Error(`claim ${claim.code} has no review thread`);
    }

    const [owner, name] = councilCase.repo.split('/');
    const marker = markerFor(councilCase, claim.code, turn);

    const thread = await this.threadWithRoot(councilCase, claim);

    if (!thread) {
      this.warnDeleted(claim.code);
      return;
    }

    if (thread.comments.some(isMarked(marker))) {
      return;
    }

    let id: number | undefined;

    try {
      const { data } = await this.octokit.rest.pulls.createReplyForReviewComment({
        owner,
        repo: name,
        pull_number: councilCase.prNumber,
        comment_id: Number(claim.githubRootCommentId),
        body: buildBody(body, marker),
      });
      ({ id } = data);
    } catch (error) {
      const failure = toCouncilError('post reply', error);
      const isMissing = failure instanceof GitHubError && failure.reason === 'missing';

      if (!isMissing || (await this.threadWithRoot(councilCase, claim))) {
        throw failure;
      }

      this.warnDeleted(claim.code);
      return;
    }

    if (!id) {
      throw new RetryableError('post reply returned no comment id');
    }
  }

  async submitReview(councilCase: CouncilCase, event: ReviewEvent, body: string): Promise<bigint> {
    const { repo, prNumber, headSha } = councilCase;
    const [owner, name] = repo.split('/');
    const marker = finalMarkerFor(councilCase);

    const existing = await this.findReview(councilCase, marker);

    if (existing.id !== undefined) {
      return existing.id;
    }

    let id: number | undefined;

    try {
      const { data } = await this.octokit.rest.pulls.createReview({
        owner,
        repo: name,
        pull_number: prNumber,
        commit_id: headSha,
        // GitHub refuses the other two from the pull request's author.
        event: existing.isOwnPullRequest ? 'COMMENT' : event,
        body: buildBody(body, marker),
      });
      ({ id } = data);
    } catch (error) {
      throw toCouncilError('post review', error);
    }

    if (!id) {
      throw new RetryableError('post review returned no review id');
    }

    // The listing gives the exact id: a JSON number rounds a large one.
    const posted = await this.findReview(councilCase, marker);

    if (posted.id === undefined) {
      throw new RetryableError('the new review is not listed yet');
    }

    return posted.id;
  }

  async getToken(): Promise<string> {
    let auth: unknown;

    try {
      // Without `refresh`, a cached App token can be 59 of its 60 minutes old.
      auth = await this.octokit.auth({ type: 'installation', refresh: true });
    } catch (error) {
      throw toCouncilError('get token', error);
    }

    const { token } = (auth ?? {}) as { token?: string };

    if (!token) {
      throw new RetryableError('get token returned no token');
    }

    return token;
  }

  async resolveThread(threadId: string): Promise<boolean> {
    return this.setResolved('resolveReviewThread', threadId);
  }

  async reopenThread(threadId: string): Promise<boolean> {
    return this.setResolved('unresolveReviewThread', threadId);
  }

  // A refusal must not stop the case, so it is a `false`, not an error.
  private async setResolved(mutation: string, threadId: string): Promise<boolean> {
    try {
      const data = await this.query<Record<string, { thread?: unknown } | undefined>>(
        mutation,
        `mutation ($threadId: ID!) { ${mutation}(input: { threadId: $threadId }) { thread { id } } }`,
        { threadId }
      );

      if (!data?.[mutation]?.thread) {
        throw new RetryableError(`${mutation} returned no thread`);
      }
    } catch (error) {
      const reason = error instanceof GitHubError ? error.reason : undefined;

      if (reason !== 'refused' && reason !== 'missing') {
        throw error;
      }

      this.logger.warn(`${(error as Error).message}; thread ${threadId} stays as it is`);
      return false;
    }

    return true;
  }

  // Someone may delete the council's comment during the debate; the review goes on without it.
  private warnDeleted(code: string): void {
    this.logger.warn(`the review comment of ${code} was deleted; reply not posted`);
  }

  private async threadWithRoot(
    councilCase: CouncilCase,
    { githubThreadId, githubRootCommentId }: ReplyClaim
  ) {
    const threads = await this.listThreads(councilCase);
    const thread = threads.find(({ id }) => id === githubThreadId);

    return thread?.comments.some(isComment(githubRootCommentId)) ? thread : undefined;
  }

  private async postComment(
    { repo, prNumber, headSha }: CouncilCase,
    anchor: Anchor,
    body: string
  ): Promise<void> {
    const [owner, name] = repo.split('/');

    let id: number | undefined;

    try {
      const { data } = await this.octokit.rest.pulls.createReviewComment({
        owner,
        repo: name,
        pull_number: prNumber,
        body,
        commit_id: headSha,
        path: anchor.path,
        ...(anchor.type === 'line' ? lineFields(anchor) : { subject_type: 'file' as const }),
      });
      ({ id } = data);
    } catch (error) {
      throw toCouncilError('post review comment', error);
    }

    // Only its presence counts: a JSON number rounds a large id, so the listing gives the exact one.
    if (!id) {
      throw new RetryableError('post review comment returned no comment id');
    }
  }

  private async findMarked(
    councilCase: CouncilCase,
    marker: string
  ): Promise<OpenedThread | undefined> {
    for (const { id, comments } of await this.listThreads(councilCase)) {
      const found = comments.find(isMarked(marker));

      if (found) {
        return { rootCommentId: BigInt(found.fullDatabaseId), threadId: id };
      }
    }

    return undefined;
  }

  private async findReview({ repo, prNumber }: CouncilCase, marker: string) {
    const [owner, name] = repo.split('/');
    let cursor: string | undefined;
    let isOwnPullRequest: boolean;

    do {
      const data = await this.query<{
        repository?: {
          pullRequest?: { viewerDidAuthor: boolean; reviews?: Page<ThreadComment> };
        };
      }>('list reviews', reviewsQuery, { owner, name, number: prNumber, cursor });
      const pullRequest = data?.repository?.pullRequest;
      const page = pullRequest?.reviews;

      if (!page) {
        throw new RetryableError('list reviews returned no reviews');
      }

      const found = page.nodes.find(isMarked(marker));
      isOwnPullRequest = pullRequest.viewerDidAuthor;

      if (found) {
        return { id: BigInt(found.fullDatabaseId), isOwnPullRequest };
      }

      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined;
    } while (cursor);

    return { isOwnPullRequest };
  }

  // shortcut: reads every comment of the pull request before each write, with no page limit, since a
  // missed comment is posted twice; narrow it when large pull requests use up the rate limit.
  private async listThreads({ repo, prNumber }: CouncilCase) {
    const [owner, name] = repo.split('/');
    const threads: { id: string; comments: ThreadComment[] }[] = [];
    let cursor: string | undefined;

    do {
      const data = await this.query<{
        repository?: { pullRequest?: { reviewThreads?: Page<ListedThread> } };
      }>('list review threads', threadsQuery, { owner, name, number: prNumber, cursor });
      const page = data?.repository?.pullRequest?.reviewThreads;

      if (!page) {
        throw new RetryableError('list review threads returned no threads');
      }

      for (const { id, comments } of page.nodes) {
        threads.push({ id, comments: await this.allComments(id, comments) });
      }

      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined;
    } while (cursor);

    return threads;
  }

  private async allComments(threadId: string, first: Page<ThreadComment>) {
    const comments = [...first.nodes];
    let { pageInfo } = first;

    while (pageInfo.hasNextPage) {
      const data = await this.query<{ node?: { comments?: Page<ThreadComment> } }>(
        'list thread comments',
        commentsQuery,
        {
          threadId,
          cursor: pageInfo.endCursor,
        }
      );
      const page = data?.node?.comments;

      if (!page) {
        throw new RetryableError('list thread comments returned no comments');
      }

      comments.push(...page.nodes);
      ({ pageInfo } = page);
    }

    return comments;
  }

  private async query<Data>(
    operation: string,
    query: string,
    variables: Record<string, unknown>
  ): Promise<Data> {
    try {
      return await this.octokit.graphql<Data>(query, variables);
    } catch (error) {
      throw toCouncilError(operation, error);
    }
  }
}
