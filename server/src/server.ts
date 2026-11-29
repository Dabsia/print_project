import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { createApp } from './app.js';
import { ConfigError, loadConfig, type Config } from './config/env.js';
import { fileStoreFromConfig } from './lib/fileStore.js';
import { createLogger } from './lib/logger.js';
import { logMailer, smtpMailer } from './lib/mailer.js';
import { paystackClient } from './lib/paystack.js';
import { createPrisma } from './lib/prisma.js';
import { createRedis } from './lib/redis.js';
import { buildFeatures } from './routes/index.js';

const SHUTDOWN_GRACE_MS = 10_000;
/** How often expired jobs are marked and deleted or expired documents cleared out of storage. */
const CLEANUP_MS = 15 * 60_000;

function readConfig(): Config {
  try {
    return loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
}

const config = readConfig();
const logger = createLogger({ level: config.LOG_LEVEL, nodeEnv: config.NODE_ENV });
const prisma = createPrisma(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL, logger);

const redisStore = (prefix: string) =>
  new RedisStore({
    prefix,
    sendCommand: (command: string, ...args: string[]) => redis.call(command, ...args) as Promise<RedisReply>,
  });

const mailer =
  config.MAIL_DRIVER === 'smtp' && config.SMTP_URL ? smtpMailer(config.SMTP_URL, config.MAIL_FROM) : logMailer(logger);

const store = fileStoreFromConfig(config);

const paystack = config.PAYSTACK_SECRET_KEY ? paystackClient(config.PAYSTACK_SECRET_KEY, config.PAYSTACK_BASE_URL) : null;
if (!paystack) logger.warn('PAYSTACK_SECRET_KEY is not set: wallet top-ups are switched off');

const { routes, documents, jobs, wallet } = buildFeatures({
  config,
  logger,
  prisma,
  mailer,
  store,
  paystack,
  rateLimitStore: redisStore,
});

const app = createApp({
  config,
  logger,
  readinessChecks: {
    database: () => prisma.$queryRaw`SELECT 1`,
    redis: () => redis.ping(),
    storage: () => store.check(),
  },
  rateLimitStore: redisStore('rl:global:'),
  routes,
});

const server = app.listen(config.PORT, config.HOST, () => {
  logger.info({ host: config.HOST, port: config.PORT }, 'server listening');
});

// Drop slow or stalled connections so they can't tie the server up. The
// request limit is long enough for a 10 MB upload on a slow mobile connection.
server.headersTimeout = 20_000;
server.requestTimeout = 120_000;
// Longer than a typical load balancer's idle timeout, to avoid dropped requests.
server.keepAliveTimeout = 65_000;

async function cleanUp(): Promise<void> {
  try {
    const { checked, abandoned } = await wallet.reconcilePending();
    if (checked > 0 || abandoned > 0) logger.info({ checked, abandoned }, 'checked unconfirmed payments with Paystack');
  } catch (err) {
    logger.error({ err }, 'payment reconciliation failed; will retry');
  }
  try {
    const expired = await jobs.expireUnpaid();
    if (expired > 0) logger.info({ expired }, 'marked unpaid print jobs as expired');
  } catch (err) {
    logger.error({ err }, 'print job cleanup failed; will retry');
  }
  try {
    const removed = await documents.purgeExpired();
    if (removed > 0) logger.info({ removed }, 'removed deleted and expired documents');
  } catch (err) {
    logger.error({ err }, 'document cleanup failed; will retry');
  }
}
void cleanUp();
const cleanupTimer = setInterval(() => void cleanUp(), CLEANUP_MS);
cleanupTimer.unref();

let shuttingDown = false;

async function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(cleanupTimer);
  logger.info({ signal }, 'shutting down');

  const force = setTimeout(() => {
    logger.error('shutdown took too long, forcing exit');
    process.exit(1);
  }, SHUTDOWN_GRACE_MS);
  force.unref();

  // Stop taking new requests, let in-flight ones finish, then close connections.
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
  logger.info('shutdown complete');
  process.exit(exitCode);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

// An unexpected error leaves the process in an unknown state. Log it and
// restart cleanly (the host restarts the process) rather than keep running.
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection');
  void shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  void shutdown('uncaughtException', 1);
});
