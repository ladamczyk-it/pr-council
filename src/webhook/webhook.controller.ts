import {
  Body,
  Controller,
  Headers,
  HttpCode,
  NotImplementedException,
  Post,
  UseGuards,
} from '@nestjs/common';

import { GitHubSignatureGuard } from './github-signature.guard.js';

@Controller('webhooks/github')
export class WebhookController {
  @Post()
  @HttpCode(202)
  @UseGuards(GitHubSignatureGuard)
  // Unknown, because the global pipe would refuse the many properties GitHub sends to a DTO.
  handle(
    @Body() body: unknown,
    @Headers('x-github-event') event: string | undefined
  ): { ignored: string } {
    const installationId = (body as { installation?: { id?: unknown } | null } | undefined)
      ?.installation?.id;

    // GitHub signs the events of anyone who installs a public App with our secret too.
    if (installationId !== Number(process.env.GITHUB_APP_INSTALLATION_ID)) {
      return { ignored: "the event is not from the council's installation" };
    }

    if (event !== 'pull_request') {
      return { ignored: 'only pull_request events start a case' };
    }

    // Ticket 1.5 opens the case here.
    throw new NotImplementedException();
  }
}
