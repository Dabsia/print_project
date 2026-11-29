import { parseCookie } from 'cookie';
import { Router, type CookieOptions, type Request, type Response } from 'express';
import type { Config } from '../../config/env.js';
import type { PrismaClient } from '../../lib/prisma.js';
import type { AccessTokens } from '../../lib/tokens.js';
import { createRateLimiter, type RateLimitStoreFactory } from '../../middleware/rateLimit.js';
import { authOf, requireAuth } from '../../middleware/requireAuth.js';
import { validate } from '../../middleware/validate.js';
import { AppError } from '../../lib/errors.js';
import type { AuthService, SignedIn } from './authService.js';
import {
  changePasswordBody,
  forgotPasswordBody,
  loginBody,
  resetPasswordBody,
  signupBody,
  type SignupInput,
} from './schemas.js';
import type { z } from 'zod';

export const REFRESH_COOKIE = 'ysp_refresh';
/** The cookie is only sent to the auth routes, never to the rest of the API. */
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

const MINUTE = 60_000;

export interface AuthRouterDeps {
  config: Config;
  prisma: PrismaClient;
  tokens: AccessTokens;
  auth: AuthService;
  /** Redis in production; omitted in tests (in-memory). */
  rateLimitStore?: RateLimitStoreFactory;
}

function body<T extends z.ZodType>(res: Response, _schema: T): z.infer<T> {
  return res.locals.validated?.body as z.infer<T>;
}

export function authRouter(deps: AuthRouterDeps): Router {
  const { config, auth } = deps;
  const router = Router();

  const cookieOptions: CookieOptions = {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: config.COOKIE_SAMESITE,
    path: REFRESH_COOKIE_PATH,
  };

  function sendSignedIn(res: Response, status: number, result: SignedIn): void {
    res.cookie(REFRESH_COOKIE, result.refreshToken, { ...cookieOptions, expires: result.refreshExpiresAt });
    res.status(status).json({ user: result.user, accessToken: result.accessToken, expiresIn: result.expiresIn });
  }

  function clearRefreshCookie(res: Response): void {
    res.clearCookie(REFRESH_COOKIE, cookieOptions);
  }

  function readRefreshCookie(req: Request): string | undefined {
    const header = req.headers.cookie;
    if (!header) return undefined;
    const value = parseCookie(header)[REFRESH_COOKIE];
    return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
  }

  const limiter = (prefix: string, options: Omit<Parameters<typeof createRateLimiter>[0], 'failOpen' | 'store'>) =>
    createRateLimiter({
      ...options,
      failOpen: false,
      ...(deps.rateLimitStore ? { store: deps.rateLimitStore(`rl:${prefix}:`) } : {}),
    });

  // Per IP, generous because a whole campus can share one address.
  const perIp = limiter('auth-ip', {
    windowMs: 15 * MINUTE,
    limit: 200,
    message: 'Too many attempts from your network. Please wait a few minutes and try again.',
  });
  // Per account: wrong passwords only, so the real owner isn't blocked by success.
  const loginPerEmail = limiter('login-email', {
    windowMs: 15 * MINUTE,
    limit: 10,
    skipSuccessfulRequests: true,
    keyGenerator: (_req, res) => `email:${(res.locals.validated?.body as { email: string }).email}`,
    message: 'Too many failed sign-in attempts for this account. Please wait 15 minutes or reset your password.',
  });
  const resetPerEmail = limiter('reset-email', {
    windowMs: 60 * MINUTE,
    limit: 3,
    keyGenerator: (_req, res) => `email:${(res.locals.validated?.body as { email: string }).email}`,
    message: 'A reset link was sent recently. Please check your inbox, or try again in an hour.',
  });
  const changePerUser = limiter('change-password', {
    windowMs: 15 * MINUTE,
    limit: 10,
    skipSuccessfulRequests: true,
    keyGenerator: (_req, res) => `user:${authOf(res).userId}`,
  });

  const signedInOnly = requireAuth(deps.tokens, deps.prisma);
  const userAgent = (req: Request) => req.get('user-agent');

  router.post('/signup', perIp, validate({ body: signupBody }), async (req, res) => {
    const input: SignupInput = body(res, signupBody);
    sendSignedIn(res, 201, await auth.signup(input, userAgent(req)));
  });

  router.post('/login', perIp, validate({ body: loginBody }), loginPerEmail, async (req, res) => {
    const { email, password } = body(res, loginBody);
    sendSignedIn(res, 200, await auth.login(email, password, userAgent(req)));
  });

  router.post('/refresh', async (req, res) => {
    const token = readRefreshCookie(req);
    if (!token) throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Your session has ended. Please sign in again.');
    try {
      sendSignedIn(res, 200, await auth.refresh(token));
    } catch (err) {
      if (err instanceof AppError && err.status === 401) clearRefreshCookie(res);
      throw err;
    }
  });

  router.post('/logout', async (req, res) => {
    const token = readRefreshCookie(req);
    if (token) await auth.logout(token);
    clearRefreshCookie(res);
    res.status(204).end();
  });

  router.post('/logout-all', signedInOnly, async (_req, res) => {
    await auth.revokeAllSessions(authOf(res).userId);
    clearRefreshCookie(res);
    res.status(204).end();
  });

  router.post('/forgot-password', perIp, validate({ body: forgotPasswordBody }), resetPerEmail, (_req, res) => {
    auth.requestPasswordReset(body(res, forgotPasswordBody).email);
    res.status(202).json({ message: 'If an account exists for that email, we have sent a link to reset the password.' });
  });

  router.post('/reset-password', perIp, validate({ body: resetPasswordBody }), async (_req, res) => {
    const { token, password } = body(res, resetPasswordBody);
    await auth.resetPassword(token, password);
    clearRefreshCookie(res);
    res.status(204).end();
  });

  router.post('/change-password', signedInOnly, validate({ body: changePasswordBody }), changePerUser, async (
    _req,
    res,
  ) => {
    const { userId, sessionId } = authOf(res);
    const { currentPassword, newPassword } = body(res, changePasswordBody);
    await auth.changePassword(userId, sessionId, currentPassword, newPassword);
    res.status(204).end();
  });

  return router;
}
