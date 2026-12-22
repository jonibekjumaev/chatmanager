import { INestApplication } from '@nestjs/common';
import type { Express } from 'express';
import { loadEnv } from './config/env';

/** Settings shared by the real server and the tests. */
export function configureApp(app: INestApplication) {
  const env = loadEnv();
  // Behind a reverse proxy every request would otherwise appear to come from the proxy's own IP,
  // and the rate limiter (login brute force!) would treat all users as one. Only trust as many
  // hops as really exist: a client can forge X-Forwarded-For when nothing strips it.
  if (env.TRUST_PROXY_HOPS > 0) {
    (app.getHttpAdapter().getInstance() as Express).set('trust proxy', env.TRUST_PROXY_HOPS);
  }
  app.enableCors({ origin: env.DASHBOARD_ORIGIN, credentials: true });
  app.enableShutdownHooks();
}
