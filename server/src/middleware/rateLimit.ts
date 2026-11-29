import type { Request, RequestHandler, Response } from 'express';
import { rateLimit, type Store } from 'express-rate-limit';
import { AppError } from '../lib/errors.js';

export interface RateLimitOptions {
  windowMs: number;
  limit: number;
  /** Shared store (Redis) so the limit holds across every server instance. */
  store?: Store;
  /**
   * What to do if the store (Redis) is unreachable. The general limiter fails
   * open so a Redis outage doesn't take the whole site down. Limiters that
   * guard logins or payments must fail closed.
   */
  failOpen: boolean;
  message?: string;
  /** Count by something other than the client IP, such as the email being tried. */
  keyGenerator?: (req: Request, res: Response) => string;
  /** Count only failed requests (wrong passwords), not successful ones. */
  skipSuccessfulRequests?: boolean;
}

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const limiter = rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    passOnStoreError: options.failOpen,
    skipSuccessfulRequests: options.skipSuccessfulRequests ?? false,
    ...(options.store ? { store: options.store } : {}),
    ...(options.keyGenerator ? { keyGenerator: options.keyGenerator } : {}),
    handler(_req, _res, next) {
      next(new AppError(429, 'RATE_LIMITED', options.message ?? 'Too many requests. Please wait and try again.'));
    },
  });

  if (options.failOpen) return limiter;

  // Failing closed: if the store is down, refuse with a clear 503 rather
  // than letting unlimited password guesses through.
  // The limiter reports store errors through next(error); its own 429s
  // arrive as AppErrors and pass through unchanged.
  return (req, res, next) => {
    const unavailable = () =>
      new AppError(503, 'TEMPORARILY_UNAVAILABLE', 'This is unavailable right now. Please try again shortly.');
    void Promise.resolve(
      limiter(req, res, (err?: unknown) => {
        if (err === undefined || err === 'route' || err === 'router' || err instanceof AppError) {
          next(err as Parameters<typeof next>[0]);
          return;
        }
        req.log.error({ err }, 'rate limit store failed; refusing request');
        next(unavailable());
      }),
    ).catch((err: unknown) => {
      req.log.error({ err }, 'rate limit store failed; refusing request');
      next(unavailable());
    });
  };
}

/** Builds a separate store per limiter, so their counts don't mix. */
export type RateLimitStoreFactory = (prefix: string) => Store;
