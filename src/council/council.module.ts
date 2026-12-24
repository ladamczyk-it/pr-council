import { Module } from '@nestjs/common';

import { AdaptersModule } from '#src/adapters/adapters.module.js';
import { GitModule } from '#src/git/git.module.js';
import { GitHubModule } from '#src/github/github.module.js';

import { DocketService } from './docket.service.js';
import { OrchestratorService } from './orchestrator.service.js';

@Module({
  imports: [AdaptersModule, GitModule, GitHubModule],
  providers: [DocketService, OrchestratorService],
  exports: [DocketService, OrchestratorService],
})
export class CouncilModule {}
