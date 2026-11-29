import express, { type Router } from 'express';
import type { Store } from 'express-rate-limit';
import type { Config } from './config/env.js';
import type { Logger } from './lib/logger.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import { requestLogger } from './middleware/requestLogger.js';
import { corsPolicy, noStore, rejectUntrustedOrigins, securityHeaders } from './middleware/security.js';
import { healthRouter, type ReadinessCheck } from './routes/health.js';

export const JSON_BODY_LIMIT = '100kb';

declare module 'node:http' {
  interface IncomingMessage {
    /** The exact bytes of a webhook body, for checking its signature. */
    rawBody?: Buffer;
  }
}

export interface AppDeps {
  config: Config;
  logger: Logger;
  readinessChecks: Record<string, ReadinessCheck>;
  /** Redis-backed in production; omitted in tests (in-memory). */
  rateLimitStore?: Store;
  /** Feature routers, mounted under /api/v1 (auth, documents, jobs, ...). */
  routes?: { path: string; router: Router }[];
}

/**
 * Builds the Express app without starting it, so tests can exercise the real
 * middleware stack. The order matters: cheap checks run first, so abusive
 * traffic is rejected before the server parses or processes anything.
 */
export function createApp(deps: AppDeps): express.Express {
  const { config } = deps;
  const app = express();

  app.disable('x-powered-by');
  // Trust exactly as many proxies as we run behind. Trusting more would let a
  // client fake its IP with X-Forwarded-For and dodge rate limits.
  app.set('trust proxy', config.TRUST_PROXY);
  app.set('query parser', 'simple');

  app.use(requestLogger(deps.logger));
  app.use(securityHeaders());
  app.use(noStore);
  app.use(corsPolicy(config.CORS_ORIGINS));
  app.use(rejectUntrustedOrigins(config.CORS_ORIGINS));

  app.use('/health', healthRouter(deps.readinessChecks));

  app.use(
    createRateLimiter({
      windowMs: config.RATE_LIMIT_WINDOW_MS,
      limit: config.RATE_LIMIT_MAX,
      failOpen: true,
      ...(deps.rateLimitStore ? { store: deps.rateLimitStore } : {}),
    }),
  );

  app.use(
    express.json({
      limit: JSON_BODY_LIMIT,
      strict: true,
      // Webhook signatures are over the exact bytes sent, so keep them for those routes.
      verify(req, _res, buf) {
        if (req.url?.startsWith('/api/v1/webhooks/')) req.rawBody = Buffer.from(buf);
      },
    }),
  );

  for (const { path, router } of deps.routes ?? []) {
    app.use(`/api/v1${path}`, router);
  }

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
