import type { Router } from 'express';
import type { Config } from '../config/env.js';
import type { FileStore } from '../lib/fileStore.js';
import type { Logger } from '../lib/logger.js';
import type { Mailer } from '../lib/mailer.js';
import type { PrismaClient } from '../lib/prisma.js';
import { AccessTokens } from '../lib/tokens.js';
import type { RateLimitStoreFactory } from '../middleware/rateLimit.js';
import { authRouter } from '../modules/auth/authRoutes.js';
import { AuthService } from '../modules/auth/authService.js';
import { DocumentService } from '../modules/documents/documentService.js';
import { documentsRouter } from '../modules/documents/documentsRoutes.js';
import { PrintJobService } from '../modules/printJobs/printJobService.js';
import { printJobsRouter } from '../modules/printJobs/printJobsRoutes.js';
import { usersRouter } from '../modules/users/usersRoutes.js';

export interface FeatureDeps {
  config: Config;
  logger: Logger;
  prisma: PrismaClient;
  mailer: Mailer;
  store: FileStore;
  rateLimitStore?: RateLimitStoreFactory;
}

/** Builds every feature router. Shared by the real server and the tests. */
export function buildFeatures(deps: FeatureDeps) {
  const { config, prisma } = deps;
  const tokens = new AccessTokens(config.JWT_SECRET, config.ACCESS_TOKEN_TTL_SECONDS);
  const auth = new AuthService({
    prisma,
    tokens,
    mailer: deps.mailer,
    logger: deps.logger,
    sessionTtlDays: config.SESSION_TTL_DAYS,
    appUrl: config.APP_URL,
  });

  const documents = new DocumentService({
    prisma,
    store: deps.store,
    logger: deps.logger,
    retentionDays: config.DOCUMENT_RETENTION_DAYS,
    maxPerUser: config.MAX_DOCUMENTS_PER_USER,
  });

  const jobs = new PrintJobService({
    prisma,
    logger: deps.logger,
    unpaidJobTtlHours: config.UNPAID_JOB_TTL_HOURS,
    maxUnpaidJobs: config.MAX_UNPAID_JOBS,
  });

  const routes: { path: string; router: Router }[] = [
    {
      path: '/auth',
      router: authRouter({
        config,
        prisma,
        tokens,
        auth,
        ...(deps.rateLimitStore ? { rateLimitStore: deps.rateLimitStore } : {}),
      }),
    },
    { path: '/users', router: usersRouter({ prisma, tokens }) },
    {
      path: '/documents',
      router: documentsRouter({
        prisma,
        tokens,
        documents,
        maxUploadBytes: config.UPLOAD_MAX_MB * 1024 * 1024,
        ...(deps.rateLimitStore ? { rateLimitStore: deps.rateLimitStore } : {}),
      }),
    },
    { path: '/print-jobs', router: printJobsRouter({ prisma, tokens, jobs }) },
  ];

  return { routes, auth, tokens, documents, jobs };
}
