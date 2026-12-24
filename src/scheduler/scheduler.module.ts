import { Module } from '@nestjs/common';

import { CouncilModule } from '#src/council/council.module.js';
import { CouncilQueueModule } from '#src/queue/council-queue.module.js';

import { RetrySweeperService } from './retry-sweeper.service.js';

@Module({
  imports: [CouncilModule, CouncilQueueModule],
  providers: [RetrySweeperService],
})
export class SchedulerModule {}
