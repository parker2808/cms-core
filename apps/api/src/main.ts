import 'reflect-metadata';

import { RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module.js';
import { apiConfig } from './config.js';

export async function bootstrap() {
  const config = apiConfig();
  const app = await NestFactory.create(AppModule, { bodyParser: true });
  app.setGlobalPrefix('api/cms', { exclude: [
    { path: 'api/public/pages/:key', method: RequestMethod.GET },
  ] });
  app.enableCors({ origin: config.adminOrigin, credentials: true });
  app.use((_request: unknown, response: { setHeader: (key: string, value: string) => void }, next: () => void) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  await app.listen(Number(process.env.PORT ?? 3001), '0.0.0.0');
  return app;
}

if (process.env.NODE_ENV !== 'test') void bootstrap();
