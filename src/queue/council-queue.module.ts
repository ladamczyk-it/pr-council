import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { CouncilQueue } from './council-queue.js';

@Module({
  imports: [BullModule.registerQueue({ name: 'pr-council' })],
  providers: [CouncilQueue],
  exports: [CouncilQueue],
})
export class CouncilQueueModule {}
