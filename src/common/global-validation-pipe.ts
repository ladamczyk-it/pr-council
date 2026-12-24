import { ValidationPipe } from '@nestjs/common';

// Applied by configureApp in src/app-setup.ts, which the app and the specs share.
export const createGlobalValidationPipe = (): ValidationPipe =>
  new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
