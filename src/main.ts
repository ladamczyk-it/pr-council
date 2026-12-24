import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module.js';
import { createGlobalValidationPipe } from './common/global-validation-pipe.js';

import type { NestExpressApplication } from '@nestjs/platform-express';

// rawBody: GitHub signs the exact bytes, so the webhook guard needs req.rawBody.
const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });

// A long PR description takes an event past Express's 100 KB default.
app.useBodyParser('json', { limit: '1mb' });

app.useGlobalPipes(createGlobalValidationPipe());
app.enableShutdownHooks();

await app.listen(Number(process.env.PORT) || 3000);
