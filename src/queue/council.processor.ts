import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleDestroy } from '@nestjs/common';

import { Prisma } from '#generated/prisma/client.js';
import { RetryableError } from '#src/common/retryable-error.js';
import { CouncilConfig } from '#src/config/council-config.dto.js';
import { DocketService } from '#src/council/docket.service.js';
import { OrchestratorService } from '#src/council/orchestrator.service.js';

import { councilQueueName } from './council-queue.js';

import type { Job } from 'bullmq';

@Processor(councilQueueName, { concurrency: 1 })
export class CouncilProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(CouncilProcessor.name);
  private isStopping = false;

  constructor(
    private readonly docket: DocketService,
    private readonly orchestrator: OrchestratorService,
    private readonly config: CouncilConfig
  ) {
    super();
  }

  // Nest's own shutdown waits for the running job, which can be a whole case. It runs after this
  // one, and `close` returns the first call's promise.
  async onModuleDestroy(): Promise<void> {
    this.isStopping = true;
    await this.worker.close(true);
  }

  async process({ data: { caseId } }: Job<{ caseId: number }>): Promise<void> {
    const taken = await this.docket.takeCase(caseId, this.config.retry.max_retry_attempts);

    if (!taken) {
      this.logger.log(`Case ${caseId} cannot be taken`);
      return;
    }

    if (taken.status === 'FAILED_PERMANENT') {
      this.logger.error(`Case ${caseId} failed: no retry left for a run that stopped silently`);
      return;
    }

    try {
      await this.orchestrator.run(caseId);
    } catch (thrown) {
      const error = thrown instanceof Error ? thrown : new Error(String(thrown));

      // Stopping can itself fail the run, for example by closing the database. The case stays
      // locked, and is taken again once it is stale.
      if (this.isStopping) {
        this.logger.warn(`Case ${caseId} run rejected while stopping: ${error.message}`);
        return;
      }

      await this.saveFailure(caseId, taken.retryCount, error);
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<{ caseId: number }> | undefined, error: Error): void {
    this.logger.error(`Case ${job?.data.caseId}: ${error.message}`, error.stack);
  }

  private async saveFailure(caseId: number, retryCount: number, error: Error): Promise<void> {
    const failure = this.failureFor(retryCount, error);

    if (!(await this.docket.saveFailure(caseId, retryCount, failure))) {
      this.logger.log(`Case ${caseId} moved on, so its failure is not recorded: ${error.message}`);
    } else if (failure.status === 'RETRY_WAIT') {
      this.logger.warn(`Case ${caseId} will be retried: ${error.message}`);
    } else {
      this.logger.error(`Case ${caseId} failed: ${error.message}`, error.stack);
    }
  }

  private failureFor(retryCount: number, error: Error) {
    const { max_retry_attempts: retryLimit, backoff_minutes: backoff } = this.config.retry;
    const lastError = error.message;
    const isTransient =
      error instanceof RetryableError ||
      (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P1008');

    if (!isTransient || retryCount >= retryLimit) {
      return { status: 'FAILED_PERMANENT' as const, lastError };
    }

    const minutes = backoff[Math.min(retryCount, backoff.length - 1)];
    const retryAt = error instanceof RetryableError ? (error.retryAt?.getTime() ?? 0) : 0;

    return {
      status: 'RETRY_WAIT' as const,
      retryCount: retryCount + 1,
      nextRetryAt: new Date(Math.max(retryAt, Date.now() + minutes * 60_000)),
      lastError,
    };
  }
}
