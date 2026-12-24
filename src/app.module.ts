import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';

import { AdaptersModule } from './adapters/adapters.module.js';
import { CasesModule } from './cases/cases.module.js';
import { CouncilConfigModule } from './config/council-config.module.js';
import { CouncilModule } from './council/council.module.js';
import { GitModule } from './git/git.module.js';
import { GitHubModule } from './github/github.module.js';
import { HealthModule } from './health/health.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { CouncilQueueModule } from './queue/council-queue.module.js';
import { SchedulerModule } from './scheduler/scheduler.module.js';
import { WebhookModule } from './webhook/webhook.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    // A factory, because .env is only loaded once ConfigModule.forRoot() above has run.
    BullModule.forRootAsync({
      useFactory: () => ({
        connection: {
          host: process.env.REDIS_HOST ?? '127.0.0.1',
          port: Number(process.env.REDIS_PORT ?? 6379),
          db: Number(process.env.REDIS_DB ?? 0),
        },
      }),
    }),
    PrismaModule,
    CouncilConfigModule,
    AdaptersModule,
    GitModule,
    GitHubModule,
    CouncilModule,
    CouncilQueueModule,
    SchedulerModule,
    WebhookModule,
    CasesModule,
    HealthModule,
  ],
})
export class AppModule {}
