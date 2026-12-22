import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module.js';
import { createGlobalValidationPipe } from './common/global-validation-pipe.js';

// rawBody: GitHub signs the exact bytes, so the webhook guard needs req.rawBody.
const app = await NestFactory.create(AppModule, { rawBody: true });

app.useGlobalPipes(createGlobalValidationPipe());
app.enableShutdownHooks();

await app.listen(Number(process.env.PORT) || 3000);
