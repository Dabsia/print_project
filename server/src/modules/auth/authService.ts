import { Prisma, type User } from '../../generated/prisma/client.js';
import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import { escapeHtml, type Mailer } from '../../lib/mailer.js';
import { burnPasswordCheck, hashPassword, passwordNeedsRehash, verifyPassword } from '../../lib/passwords.js';
import type { PrismaClient } from '../../lib/prisma.js';
import { hashToken, randomToken, type AccessTokens } from '../../lib/tokens.js';
import { toUserView, type UserView } from '../users/userView.js';
import type { SignupInput } from './schemas.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
/**
 * Two browser tabs can refresh at the same moment with the same cookie. The
 * loser of that race gets a "retry" answer instead of being treated as a thief,
 * as long as the token was used only moments ago.
 */
const REFRESH_RACE_GRACE_MS = 30_000;

export interface AuthServiceDeps {
  prisma: PrismaClient;
  tokens: AccessTokens;
  mailer: Mailer;
  logger: Logger;
  sessionTtlDays: number;
  appUrl: string;
}

export interface SignedIn {
  user: UserView;
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
}

export const invalidCredentials = () => new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
const invalidRefresh = () => new AppError(401, 'INVALID_REFRESH_TOKEN', 'Your session has ended. Please sign in again.');
const invalidResetToken = () =>
  new AppError(400, 'INVALID_RESET_TOKEN', 'This reset link is invalid or has expired. Please request a new one.');

export class AuthService {
  constructor(private readonly deps: AuthServiceDeps) {}

  async signup(input: SignupInput, userAgent: string | undefined): Promise<SignedIn> {
    const passwordHash = await hashPassword(input.password);
    let user: User;
    try {
      user = await this.deps.prisma.user.create({
        data: {
          email: input.email,
          passwordHash,
          firstName: input.fullName.firstName,
          lastName: input.fullName.lastName,
          phone: input.phone,
          termsAcceptedAt: new Date(),
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Try signing in instead.');
      }
      throw err;
    }
    return this.startSession(user, userAgent);
  }

  async login(email: string, password: string, userAgent: string | undefined): Promise<SignedIn> {
    const user = await this.deps.prisma.user.findUnique({ where: { email } });
    if (!user) {
      await burnPasswordCheck(password);
      throw invalidCredentials();
    }
    if (!(await verifyPassword(user.passwordHash, password))) {
      throw invalidCredentials();
    }
    if (passwordNeedsRehash(user.passwordHash)) {
      await this.deps.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await hashPassword(password) },
      });
    }
    return this.startSession(user, userAgent);
  }

  /** Swaps a refresh token for a new one plus a new access token. */
  async refresh(rawToken: string): Promise<SignedIn> {
    const { prisma, logger } = this.deps;
    const now = new Date();
    const token = await prisma.refreshToken.findUnique({
      where: { tokenHash: hashToken(rawToken) },
      include: { session: { include: { user: true } } },
    });
    if (!token) throw invalidRefresh();

    const { session } = token;
    if (session.revokedAt || session.expiresAt <= now) throw invalidRefresh();

    if (token.usedAt) {
      if (now.getTime() - token.usedAt.getTime() <= REFRESH_RACE_GRACE_MS) throw refreshConflict();
      // A token that was swapped long ago came back: someone copied it.
      await prisma.session.update({ where: { id: session.id }, data: { revokedAt: now } });
      logger.warn({ sessionId: session.id, userId: session.userId }, 'refresh token reused; session revoked');
      throw invalidRefresh();
    }

    const nextToken = randomToken();
    const claimed = await prisma.$transaction(async (tx) => {
      // Only one request can claim the token, even if two arrive together.
      const { count } = await tx.refreshToken.updateMany({
        where: { id: token.id, usedAt: null },
        data: { usedAt: now },
      });
      if (count === 0) return false;
      await tx.refreshToken.create({ data: { sessionId: session.id, tokenHash: hashToken(nextToken) } });
      await tx.session.update({ where: { id: session.id }, data: { lastUsedAt: now } });
      return true;
    });
    if (!claimed) throw refreshConflict();

    return {
      user: toUserView(session.user),
      ...(await this.accessTokenFor(session.user, session.id)),
      refreshToken: nextToken,
      refreshExpiresAt: session.expiresAt,
    };
  }

  /** Signs out the device holding this refresh token. Unknown tokens are ignored. */
  async logout(rawToken: string): Promise<void> {
    const token = await this.deps.prisma.refreshToken.findUnique({
      where: { tokenHash: hashToken(rawToken) },
      select: { sessionId: true },
    });
    if (!token) return;
    await this.deps.prisma.session.updateMany({
      where: { id: token.sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Signs out every device, optionally keeping the current one. */
  async revokeAllSessions(userId: string, exceptSessionId?: string): Promise<void> {
    await this.deps.prisma.session.updateMany({
      where: { userId, revokedAt: null, ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}) },
      data: { revokedAt: new Date() },
    });
  }

  /**
   * Emails a reset link if the account exists. Runs in the background so the
   * response takes the same time either way and doesn't reveal which emails
   * have accounts.
   */
  requestPasswordReset(email: string): void {
    this.sendResetEmail(email).catch((err: unknown) => {
      this.deps.logger.error({ err }, 'password reset email failed');
    });
  }

  /** For tests: the background part of requestPasswordReset. */
  async sendResetEmail(email: string): Promise<void> {
    const { prisma, mailer, appUrl } = this.deps;
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) return;

    const token = randomToken();
    await prisma.$transaction([
      // Only the newest link works.
      prisma.passwordResetToken.deleteMany({ where: { userId: user.id } }),
      prisma.passwordResetToken.create({
        data: { userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS) },
      }),
    ]);

    // The token goes after "#", which browsers never send to any server, so
    // it can't end up in web server logs or Referer headers.
    const link = `${appUrl}/reset-password#token=${token}`;
    await mailer.send({
      to: user.email,
      subject: 'Reset your YourSmartPrint password',
      text: [
        `Hi ${user.firstName},`,
        '',
        'Someone asked to reset the password for your YourSmartPrint account.',
        `To choose a new password, open this link within 30 minutes:`,
        '',
        link,
        '',
        "If this wasn't you, ignore this email. Your password stays the same.",
      ].join('\n'),
      html: `<p>Hi ${escapeHtml(user.firstName)},</p>
<p>Someone asked to reset the password for your YourSmartPrint account. To choose a new password, open this link within 30 minutes:</p>
<p><a href="${escapeHtml(link)}">Reset my password</a></p>
<p>If this wasn't you, ignore this email. Your password stays the same.</p>`,
    });
  }

  async resetPassword(rawToken: string, newPassword: string): Promise<void> {
    const { prisma } = this.deps;
    const now = new Date();
    const token = await prisma.passwordResetToken.findUnique({ where: { tokenHash: hashToken(rawToken) } });
    if (!token || token.usedAt || token.expiresAt <= now) throw invalidResetToken();

    const passwordHash = await hashPassword(newPassword);
    const done = await prisma.$transaction(async (tx) => {
      const { count } = await tx.passwordResetToken.updateMany({
        where: { id: token.id, usedAt: null },
        data: { usedAt: now },
      });
      if (count === 0) return false;
      await tx.user.update({ where: { id: token.userId }, data: { passwordHash, passwordChangedAt: now } });
      // Whoever knew the old password is signed out everywhere.
      await tx.session.updateMany({ where: { userId: token.userId, revokedAt: null }, data: { revokedAt: now } });
      await tx.passwordResetToken.deleteMany({ where: { userId: token.userId, id: { not: token.id } } });
      return true;
    });
    if (!done) throw invalidResetToken();
  }

  async changePassword(userId: string, sessionId: string, currentPassword: string, newPassword: string): Promise<void> {
    const { prisma } = this.deps;
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || !(await verifyPassword(user.passwordHash, currentPassword))) {
      throw new AppError(400, 'WRONG_PASSWORD', 'Your current password is incorrect');
    }
    const passwordHash = await hashPassword(newPassword);
    const now = new Date();
    await prisma.$transaction([
      prisma.user.update({ where: { id: userId }, data: { passwordHash, passwordChangedAt: now } }),
      prisma.session.updateMany({
        where: { userId, revokedAt: null, id: { not: sessionId } },
        data: { revokedAt: now },
      }),
      prisma.passwordResetToken.deleteMany({ where: { userId } }),
    ]);
  }

  private async startSession(user: User, userAgent: string | undefined): Promise<SignedIn> {
    const refreshToken = randomToken();
    const expiresAt = new Date(Date.now() + this.deps.sessionTtlDays * DAY_MS);
    const session = await this.deps.prisma.session.create({
      data: {
        userId: user.id,
        userAgent: userAgent?.slice(0, 255) ?? null,
        expiresAt,
        refreshTokens: { create: { tokenHash: hashToken(refreshToken) } },
      },
    });
    return {
      user: toUserView(user),
      ...(await this.accessTokenFor(user, session.id)),
      refreshToken,
      refreshExpiresAt: expiresAt,
    };
  }

  private async accessTokenFor(user: User, sessionId: string) {
    const accessToken = await this.deps.tokens.sign({ userId: user.id, sessionId, role: user.role });
    return { accessToken, expiresIn: this.deps.tokens.ttlSeconds };
  }
}

function refreshConflict(): AppError {
  return new AppError(409, 'REFRESH_CONFLICT', 'Another tab refreshed your session at the same time. Please retry.');
}
