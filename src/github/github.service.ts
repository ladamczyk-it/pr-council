import { Injectable, Logger } from '@nestjs/common';
import { Octokit } from '@octokit/rest';

import { RetryableError } from '#src/common/retryable-error.js';

import { buildBody, roleLabels } from './comment-body.js';
import { GitHubError, toCouncilError } from './github-error.js';

import type { Case, Claim } from '#generated/prisma/client.js';

type CouncilCase = Pick<Case, 'id' | 'createdAt' | 'repo' | 'prNumber' | 'headSha'>;
type Anchor =
  | { type: 'line'; path: string; startLine: number; endLine: number }
  | { type: 'file'; path: string };

// REST calls the repository `repo`; the GraphQL queries here call it `name`.
const pullRequestParameters = ({ repo, prNumber }: CouncilCase) => {
  const [owner, repoName] = repo.split('/');

  return { owner, repo: repoName, pull_number: prNumber };
};

const lineFields = ({ startLine, endLine }: Extract<Anchor, { type: 'line' }>) => ({
  ...(startLine !== endLine && { start_line: startLine, start_side: 'RIGHT' as const }),
  line: endLine,
  side: 'RIGHT' as const,
});

interface AuthoredBody {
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
  comments: Page<AuthoredBody>;
}

const authoredBodyFields = `pageInfo { hasNextPage endCursor }
  nodes { fullDatabaseId body viewerDidAuthor }`;

const threadsQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id comments(first: 100) { ${authoredBodyFields} } }
      }
    }
  }
}`;

const commentsQuery = `query ($threadId: ID!, $cursor: String) {
  node(id: $threadId) {
    ... on PullRequestReviewThread { comments(first: 100, after: $cursor) { ${authoredBodyFields} } }
  }
}`;

const reviewsQuery = `query ($owner: String!, $name: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      viewerDidAuthor
      reviews(first: 100, after: $cursor) { ${authoredBodyFields} }
    }
  }
}`;

type ThreadClaim = Pick<
  Claim,
  'code' | 'severity' | 'title' | 'objection' | 'startLine' | 'endLine'
>;

type ReplyClaim = Pick<Claim, 'code' | 'githubRootCommentId' | 'githubThreadId'>;

export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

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

type ReviewPurpose = 'final' | 'unreviewable';

const reviewMarkerFor = ({ id, createdAt }: CouncilCase, purpose: ReviewPurpose): string =>
  `<!-- pr-council:case=${id}-${createdAt.getTime()}:${purpose} -->`;

const isMarked =
  (marker: string) =>
  ({ viewerDidAuthor, body }: AuthoredBody): boolean =>
    viewerDidAuthor && body.trimEnd().split('\n').at(-1) === marker;

const isComment =
  (commentId: bigint | null) =>
  ({ fullDatabaseId }: AuthoredBody): boolean =>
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
        buildBody(
          [roleLabels.PROSECUTOR, title, ...lineNote(at, claim), claim.objection].join('\n\n'),
          marker
        )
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
        ...pullRequestParameters(councilCase),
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

  async submitReview(
    councilCase: CouncilCase,
    event: ReviewEvent,
    body: string,
    purpose: ReviewPurpose = 'final'
  ): Promise<bigint> {
    const marker = reviewMarkerFor(councilCase, purpose);

    const before = await this.readReviewState(councilCase, marker);

    if (before.markedReviewId !== undefined) {
      return before.markedReviewId;
    }

    let id: number | undefined;

    try {
      const { data } = await this.octokit.rest.pulls.createReview({
        ...pullRequestParameters(councilCase),
        commit_id: councilCase.headSha,
        // GitHub refuses the other two from the pull request's author.
        event: before.isOwnPullRequest ? 'COMMENT' : event,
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
    const { markedReviewId } = await this.readReviewState(councilCase, marker);

    if (markedReviewId === undefined) {
      throw new RetryableError('the new review is not listed yet');
    }

    return markedReviewId;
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

  async hasWriteAccess(repo: string, username: string): Promise<boolean> {
    // A race, not a signal: the limit covers the token request, and `fetchWithTimeout` sets its own.
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new RetryableError('check write access got no answer within 8 seconds')),
        8000
      );
    });

    try {
      return await Promise.race([this.readWriteAccess(repo, username), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  async resolveThread(threadId: string): Promise<boolean> {
    return this.setResolved('resolveReviewThread', threadId);
  }

  async reopenThread(threadId: string): Promise<boolean> {
    return this.setResolved('unresolveReviewThread', threadId);
  }

  private async readWriteAccess(repo: string, username: string): Promise<boolean> {
    const [owner, repoName] = repo.split('/');

    try {
      const { data } = await this.octokit.rest.repos.getCollaboratorPermissionLevel({
        owner,
        repo: repoName,
        username,
      });

      return data.permission === 'admin' || data.permission === 'write';
    } catch (error) {
      throw toCouncilError('check write access', error);
    }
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

  private async postComment(councilCase: CouncilCase, anchor: Anchor, body: string): Promise<void> {
    let id: number | undefined;

    try {
      const { data } = await this.octokit.rest.pulls.createReviewComment({
        ...pullRequestParameters(councilCase),
        body,
        commit_id: councilCase.headSha,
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

  private async readReviewState(councilCase: CouncilCase, marker: string) {
    const { owner, repo: name, pull_number: number } = pullRequestParameters(councilCase);
    let cursor: string | undefined;
    let isOwnPullRequest: boolean;

    do {
      const data = await this.query<{
        repository?: {
          pullRequest?: { viewerDidAuthor: boolean; reviews?: Page<AuthoredBody> };
        };
      }>('list reviews', reviewsQuery, { owner, name, number, cursor });
      const pullRequest = data?.repository?.pullRequest;
      const page = pullRequest?.reviews;

      if (!page) {
        throw new RetryableError('list reviews returned no reviews');
      }

      const found = page.nodes.find(isMarked(marker));
      isOwnPullRequest = pullRequest.viewerDidAuthor;

      if (found) {
        return {
          markedReviewId: BigInt(found.fullDatabaseId),
          isOwnPullRequest,
        };
      }

      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined;
    } while (cursor);

    return { isOwnPullRequest };
  }

  // shortcut: reads every comment of the pull request before each write, with no page limit, since a
  // missed comment is posted twice; narrow it when large pull requests use up the rate limit.
  private async listThreads(councilCase: CouncilCase) {
    const { owner, repo: name, pull_number: number } = pullRequestParameters(councilCase);
    const threads: { id: string; comments: AuthoredBody[] }[] = [];
    let cursor: string | undefined;

    do {
      const data = await this.query<{
        repository?: { pullRequest?: { reviewThreads?: Page<ListedThread> } };
      }>('list review threads', threadsQuery, { owner, name, number, cursor });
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

  private async allComments(threadId: string, first: Page<AuthoredBody>) {
    const comments = [...first.nodes];
    let { pageInfo } = first;

    while (pageInfo.hasNextPage) {
      const data = await this.query<{ node?: { comments?: Page<AuthoredBody> } }>(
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
