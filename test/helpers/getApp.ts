import { Test } from '@nestjs/testing';

import { AppModule } from '#src/app.module.js';
import { createGlobalValidationPipe } from '#src/common/global-validation-pipe.js';
import { OrchestratorService } from '#src/council/orchestrator.service.js';

import { appEnv } from './fakeGitHub.js';

import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';

// Mirrors src/main.ts.
export const getApp = async (): Promise<INestApplication> => {
  // Unlike src/main.ts: overwritten even when set, so a developer's real App is never live in e2e.
  Object.assign(process.env, appEnv);

  // Unlike src/main.ts: the orchestrator does nothing, so no e2e test can start a real review.
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(OrchestratorService)
    .useValue({ run: () => Promise.resolve() })
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true });

  app.useBodyParser('json', { limit: '1mb' });

  app.useGlobalPipes(createGlobalValidationPipe());
  await app.init();

  return app;
};
