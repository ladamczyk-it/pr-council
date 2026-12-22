import { ValidationPipe } from '@nestjs/common';

// Shared by src/main.ts and test/helpers/getApp.ts, so specs run the production pipeline.
export const createGlobalValidationPipe = (): ValidationPipe =>
  new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
