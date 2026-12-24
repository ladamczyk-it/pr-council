import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';

import { DocketService } from '#src/council/docket.service.js';
import { GitHubService } from '#src/github/github.service.js';
import { CouncilQueue } from '#src/queue/council-queue.js';

import { GitHubSignatureGuard } from './github-signature.guard.js';
import { readInstallationId, readPullRequestEvent } from './pull-request-event.dto.js';
import { parseTargetEvents } from './target-events.js';

@Controller('webhooks/github')
export class WebhookController {
  private readonly logger = new Logger(WebhookController.name);

  private readonly targetEvents: Set<string>;

  private readonly installationId: number;

  constructor(
    private readonly docket: DocketService,
    private readonly github: GitHubService,
    private readonly queue: CouncilQueue
  ) {
    // Read here: at module top level, .env may not be loaded yet.
    this.targetEvents = parseTargetEvents(process.env.TARGET_EVENTS);
    this.installationId = Number(process.env.GITHUB_APP_INSTALLATION_ID);
  }

  @Post()
  @HttpCode(202)
  @UseGuards(GitHubSignatureGuard)
  // Unknown, because the global pipe would refuse the many properties GitHub sends to a DTO.
  async handle(
    @Body() body: unknown,
    @Headers('x-github-event') event: string | undefined
  ): Promise<{ caseId: number } | { ignored: string }> {
    // GitHub signs the events of anyone who installs a public App with our secret too.
    if ((await readInstallationId(body)) !== this.installationId) {
      return { ignored: "the event is not from the council's installation" };
    }

    if (event !== 'pull_request') {
      return { ignored: 'only pull_request events start a case' };
    }

    const pullRequest = await readPullRequestEvent(body).catch((error: Error) => {
      throw new BadRequestException(error.message);
    });
    const { repo, prNumber, baseRef, headRef, baseSha, headSha, prTitle, prBody, prUpdatedAt } =
      pullRequest;

    const { action, isBaseChanged, isDraft, authorLogin, authorType } = pullRequest;

    if (!this.targetEvents.has(action) || (action === 'edited' && !isBaseChanged)) {
      return { ignored: 'this action does not start a case' };
    }

    // Listed one by one: Prisma refuses the fields that are not columns of a case.
    const columns = {
      repo,
      prNumber,
      baseRef,
      headRef,
      baseSha,
      headSha,
      prTitle,
      prBody,
      prUpdatedAt,
    };

    if (isDraft) {
      await this.docket.supersedeForDraft(columns);

      return { ignored: 'the pull request is a draft' };
    }

    if (authorType === 'Bot') {
      return { ignored: 'the pull request was opened by a bot' };
    }

    if (authorLogin === null || !(await this.askForWriteAccess(repo, prNumber, authorLogin))) {
      return { ignored: 'the author has no write access' };
    }

    const answer = await this.docket.openCase(columns);

    if ('caseId' in answer) {
      this.queue.enqueue(answer.caseId);
    }

    return answer;
  }

  private async askForWriteAccess(
    repo: string,
    prNumber: number,
    username: string
  ): Promise<boolean> {
    try {
      return await this.github.hasWriteAccess(repo, username);
    } catch (error) {
      this.logger.warn(`${repo}#${prNumber}: ${(error as Error).message}`);
      throw new ServiceUnavailableException(
        'GitHub did not say whether the author has write access'
      );
    }
  }
}
