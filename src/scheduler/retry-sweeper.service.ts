import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';

import { CouncilConfig } from '#src/config/council-config.dto.js';
import { DocketService } from '#src/council/docket.service.js';
import { CouncilQueue } from '#src/queue/council-queue.js';

@Injectable()
export class RetrySweeperService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RetrySweeperService.name);

  constructor(
    private readonly docket: DocketService,
    private readonly queue: CouncilQueue,
    private readonly config: CouncilConfig,
    private readonly schedulerRegistry: SchedulerRegistry
  ) {}

  // Not a @Cron() decorator: that is evaluated before the config is loaded.
  onApplicationBootstrap(): void {
    const job = CronJob.from({
      cronTime: this.config.retry.poll_cron,
      onTick: () => this.sweep(),
      start: true,
      errorHandler: (thrown) => {
        const reason = thrown instanceof Error ? thrown.message : String(thrown);
        this.logger.error(`The sweep failed: ${reason}`);
      },
    });
    this.schedulerRegistry.addCronJob('retry-sweeper', job);
  }

  async sweep(): Promise<void> {
    for (const caseId of await this.docket.dueCaseIds()) {
      try {
        await this.queue.enqueue(caseId);
      } catch (thrown) {
        // With Redis down each enqueue takes 5 seconds to fail, so the rest wait for the next sweep.
        const reason = thrown instanceof Error ? thrown.message : String(thrown);
        this.logger.error(`Case ${caseId} could not be enqueued: ${reason}`);
        return;
      }
    }
  }
}
