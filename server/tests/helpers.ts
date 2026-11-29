import { Writable } from 'node:stream';
import { createApp, type AppDeps } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { createLogger } from '../src/lib/logger.js';

export const FRONTEND = 'http://localhost:5173';

export const baseEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgresql://user:db-secret-pw@127.0.0.1:5432/app',
  REDIS_URL: 'redis://:redis-secret-pw@127.0.0.1:6379',
  CORS_ORIGINS: FRONTEND,
  RATE_LIMIT_MAX: '1000',
  JWT_SECRET: 'test-only-jwt-secret-0123456789abcdefghijklmnop',
  APP_URL: FRONTEND,
};

/** Collects log lines so tests can check what would be written to logs. */
export function captureLogs() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      lines.push(...chunk.toString().split('\n').filter(Boolean));
      done();
    },
  });
  return { stream, lines, text: () => lines.join('\n') };
}

export function buildApp(overrides: { env?: Record<string, string>; deps?: Partial<AppDeps> } = {}) {
  const config = loadConfig({ ...baseEnv, ...overrides.env });
  const logs = captureLogs();
  const logger = createLogger({ level: 'info', nodeEnv: 'test' }, logs.stream);
  const app = createApp({
    config,
    logger,
    readinessChecks: { database: async () => {}, redis: async () => {} },
    ...overrides.deps,
  });
  return { app, logs };
}
