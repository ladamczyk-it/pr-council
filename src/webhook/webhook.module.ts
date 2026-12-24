import { Module } from '@nestjs/common';

import { CouncilModule } from '#src/council/council.module.js';
import { GitHubModule } from '#src/github/github.module.js';
import { CouncilQueueModule } from '#src/queue/council-queue.module.js';

import { WebhookController } from './webhook.controller.js';

@Module({
  imports: [CouncilModule, GitHubModule, CouncilQueueModule],
  controllers: [WebhookController],
})
export class WebhookModule {}
