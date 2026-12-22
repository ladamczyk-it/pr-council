import { Test } from '@nestjs/testing';

import { AppModule } from '#src/app.module.js';
import { createGlobalValidationPipe } from '#src/common/global-validation-pipe.js';

import type { INestApplication } from '@nestjs/common';

// Mirrors src/main.ts.
export const getApp = async (): Promise<INestApplication> => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ rawBody: true });

  app.useGlobalPipes(createGlobalValidationPipe());
  await app.init();

  return app;
};
