import type { RequestHandler } from 'express';
import type { PrismaClient } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';
import type { AccessClaims, AccessTokens } from '../lib/tokens.js';

declare module 'express-serve-static-core' {
  interface Locals {
    auth?: AccessClaims;
  }
}

const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

export function unauthenticated(): AppError {
  return new AppError(401, 'UNAUTHENTICATED', 'Please sign in to continue');
}

/**
 * Accepts `Authorization: Bearer <access token>`. Besides checking the
 * signature and expiry, it confirms the session still exists, so signing out
 * or resetting a password takes effect immediately rather than when the
 * access token expires.
 */
export function requireAuth(tokens: AccessTokens, prisma: PrismaClient): RequestHandler {
  return async (req, res, next) => {
    const match = BEARER.exec(req.headers.authorization ?? '');
    const claims = match ? await tokens.verify(match[1]!) : null;
    if (!claims) {
      next(unauthenticated());
      return;
    }

    const session = await prisma.session.findUnique({
      where: { id: claims.sessionId },
      select: { userId: true, revokedAt: true, expiresAt: true },
    });
    if (!session || session.userId !== claims.userId || session.revokedAt || session.expiresAt <= new Date()) {
      next(unauthenticated());
      return;
    }

    res.locals.auth = claims;
    next();
  };
}

/** Reads the signed-in user's claims. Only use after requireAuth. */
export function authOf(res: { locals: { auth?: AccessClaims } }): AccessClaims {
  if (!res.locals.auth) throw unauthenticated();
  return res.locals.auth;
}
