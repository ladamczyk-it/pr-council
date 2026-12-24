import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { CouncilModule } from '#src/council/council.module.js';

import { CouncilQueue } from './council-queue.js';
import { CouncilProcessor } from './council.processor.js';

@Module({
  imports: [BullModule.registerQueue({ name: 'pr-council' }), CouncilModule],
  providers: [CouncilQueue, CouncilProcessor],
  exports: [CouncilQueue],
})
export class CouncilQueueModule {}
