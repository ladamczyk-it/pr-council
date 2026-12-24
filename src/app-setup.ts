import { createGlobalValidationPipe } from './common/global-validation-pipe.js';

import type { NestApplicationOptions } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';

// rawBody: GitHub signs the exact bytes, so the webhook guard needs req.rawBody.
export const appOptions: NestApplicationOptions = { rawBody: true };

export const configureApp = (app: NestExpressApplication): void => {
  // A long PR description takes an event past Express's 100 KB default.
  app.useBodyParser('json', { limit: '1mb' });

  app.useGlobalPipes(createGlobalValidationPipe());
};
