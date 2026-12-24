import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { CouncilModule } from '#src/council/council.module.js';

import { CouncilQueue, councilQueueName } from './council-queue.js';
import { CouncilProcessor } from './council.processor.js';

@Module({
  imports: [BullModule.registerQueue({ name: councilQueueName }), CouncilModule],
  providers: [CouncilQueue, CouncilProcessor],
  exports: [CouncilQueue],
})
export class CouncilQueueModule {}
