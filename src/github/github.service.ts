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

type ThreadClaim = Pick<
  Claim,
  'code' | 'severity' | 'title' | 'objection' | 'startLine' | 'endLine'
>;

// Only a file comment needs it: a line comment shows its lines by itself.
const lineNote = (anchor: Anchor, { startLine, endLine }: ThreadClaim): string[] => {
  if (anchor.type === 'line' || startLine === null) {
    return [];
  }

  const lastLine = endLine ?? startLine;

  return [startLine === lastLine ? `Line ${startLine}` : `Lines ${startLine}-${lastLine}`];
};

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
    const marker = `<!-- pr-council:case=${councilCase.id}-${councilCase.createdAt.getTime()}:claim=${claim.code}:turn=1 -->`;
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
      const found = comments.find(
        ({ viewerDidAuthor, body }) =>
          viewerDidAuthor && body.trimEnd().split('\n').at(-1) === marker
      );

      if (found) {
        return { rootCommentId: BigInt(found.fullDatabaseId), threadId: id };
      }
    }

    return undefined;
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
      }>(threadsQuery, { owner, name, number: prNumber, cursor });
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
      const data = await this.query<{ node?: { comments?: Page<ThreadComment> } }>(commentsQuery, {
        threadId,
        cursor: pageInfo.endCursor,
      });
      const page = data?.node?.comments;

      if (!page) {
        throw new RetryableError('list thread comments returned no comments');
      }

      comments.push(...page.nodes);
      ({ pageInfo } = page);
    }

    return comments;
  }

  private async query<Data>(query: string, variables: Record<string, unknown>): Promise<Data> {
    try {
      return await this.octokit.graphql<Data>(query, variables);
    } catch (error) {
      throw toCouncilError('list review threads', error);
    }
  }
}
