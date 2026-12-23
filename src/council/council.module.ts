import { Module } from '@nestjs/common';

import { DocketService } from './docket.service.js';

// Filled in by plans/04-council-orchestrator.prompt.md
@Module({ providers: [DocketService] })
export class CouncilModule {}
