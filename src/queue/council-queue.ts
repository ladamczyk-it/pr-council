import { Injectable, Logger } from '@nestjs/common';

import { CouncilProcessor } from './council.processor.js';

// The Case table is the real queue: what is lost here on a restart, the sweeper puts back.
// shortcut: one process, one case at a time; use a database-backed queue to share work between processes.
@Injectable()
export class CouncilQueue {
  private readonly logger = new Logger(CouncilQueue.name);
  /** The cases that wait or run. */
  private readonly caseIds = new Set<number>();
  private lastRun = Promise.resolve();

  constructor(private readonly processor: CouncilProcessor) {}

  enqueue(caseId: number): void {
    if (this.caseIds.has(caseId)) {
      return;
    }

    this.caseIds.add(caseId);
    this.lastRun = this.lastRun.then(() => this.run(caseId));
  }

  // Never rejects, or no later case would run.
  private async run(caseId: number): Promise<void> {
    try {
      await this.processor.process(caseId);
    } catch (thrown) {
      const error = thrown instanceof Error ? thrown : new Error(String(thrown));
      this.logger.error(`Case ${caseId}: ${error.message}`, error.stack);
    } finally {
      this.caseIds.delete(caseId);
    }
  }
}
