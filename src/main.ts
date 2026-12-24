import { NestFactory } from '@nestjs/core';

import { appOptions, configureApp } from './app-setup.js';
import { AppModule } from './app.module.js';

import type { NestExpressApplication } from '@nestjs/platform-express';

const app = await NestFactory.create<NestExpressApplication>(AppModule, appOptions);
configureApp(app);
app.enableShutdownHooks();

await app.listen(Number(process.env.PORT) || 3000);
