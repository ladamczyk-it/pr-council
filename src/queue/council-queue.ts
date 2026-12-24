import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';

export const councilQueueName = 'pr-council';

@Injectable()
export class CouncilQueue {
  constructor(@InjectQueue(councilQueueName) private readonly queue: Queue) {}

  async enqueue(caseId: number): Promise<void> {
    // queue.add never settles while Redis is down, whatever the client's own timeouts say.
    let timer: NodeJS.Timeout | undefined;
    const timeLimit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Redis did not answer within 5 seconds')), 5000);
    });
    try {
      await Promise.race([
        this.queue.add(
          'case',
          { caseId },
          { jobId: `case-${caseId}`, attempts: 1, removeOnComplete: true, removeOnFail: true }
        ),
        timeLimit,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}
