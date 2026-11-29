import { Redis } from 'ioredis';
import type { Logger } from './logger.js';

export function createRedis(url: string, logger: Logger): Redis {
  const redis = new Redis(url, {
    // Fail a command quickly instead of hanging a request while Redis is down.
    maxRetriesPerRequest: 2,
    connectTimeout: 5_000,
  });

  // Without a listener, a connection error would crash the process.
  redis.on('error', (err: Error) => logger.error({ err }, 'redis error'));

  return redis;
}

export type { Redis };
