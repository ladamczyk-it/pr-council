import { Module } from '@nestjs/common';

import { CouncilModule } from '#src/council/council.module.js';
import { CouncilQueueModule } from '#src/queue/council-queue.module.js';

import { CasesController } from './cases.controller.js';

@Module({ imports: [CouncilModule, CouncilQueueModule], controllers: [CasesController] })
export class CasesModule {}
