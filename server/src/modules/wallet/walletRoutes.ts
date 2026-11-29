import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import type { PrismaClient } from '../../lib/prisma.js';
import type { AccessTokens } from '../../lib/tokens.js';
import { createRateLimiter, type RateLimitStoreFactory } from '../../middleware/rateLimit.js';
import { authOf, requireAuth } from '../../middleware/requireAuth.js';
import { validate } from '../../middleware/validate.js';
import { toLedgerView, toPaymentView, type WalletService } from './walletService.js';

const listQuery = z.strictObject({
  cursor: z.uuid('is not a valid transaction ID').optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

// Where the student may be sent back to after paying: only pages of this app,
// so the return link can't be used to send them to another site.
const RETURN_TO = /^\/(wallet|print-job-details\/[0-9a-f-]{36})$/;

const topupBody = z.strictObject({
  amountKobo: z.number().int('must be a whole number of kobo').positive('must be more than zero'),
  returnTo: z.string().regex(RETURN_TO, 'is not a page you can return to').optional(),
});

export interface WalletRouterDeps {
  prisma: PrismaClient;
  tokens: AccessTokens;
  wallet: WalletService;
  rateLimitStore?: RateLimitStoreFactory;
}

export function walletRouter(deps: WalletRouterDeps): Router {
  const { wallet, prisma } = deps;
  const router = Router();
  router.use(requireAuth(deps.tokens, prisma));

  const perUser = (prefix: string, limit: number, windowMs: number, message: string) =>
    createRateLimiter({
      windowMs,
      limit,
      failOpen: true,
      keyGenerator: (_req, res) => `user:${authOf(res).userId}`,
      message,
      ...(deps.rateLimitStore ? { store: deps.rateLimitStore(prefix) } : {}),
    });

  router.get('/', async (_req, res) => {
    res.json({
      wallet: { balanceKobo: await wallet.balance(authOf(res).userId), currency: 'NGN' },
      limits: wallet.limits,
      paymentsEnabled: wallet.paymentsEnabled,
    });
  });

  router.get('/transactions', validate({ query: listQuery }), async (_req, res) => {
    const query = res.locals.validated?.query as z.infer<typeof listQuery>;
    const page = await wallet.entries(authOf(res).userId, query);
    res.json({ transactions: page.entries.map(toLedgerView), nextCursor: page.nextCursor });
  });

  router.post(
    '/topups',
    perUser('rl:topup:', 10, 60 * 60_000, 'You have started a lot of top-ups in the last hour. Please wait a little.'),
    validate({ body: topupBody }),
    async (_req, res) => {
      const { amountKobo, returnTo } = res.locals.validated?.body as z.infer<typeof topupBody>;
      const user = await prisma.user.findUnique({ where: { id: authOf(res).userId }, select: { id: true, email: true } });
      if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in to continue');
      const { payment, authorizationUrl } = await wallet.startTopup(user, amountKobo, returnTo);
      res.status(201).json({ payment: toPaymentView(payment), authorizationUrl });
    },
  );

  router.post(
    '/topups/:reference/verify',
    perUser('rl:verify:', 60, 15 * 60_000, 'Too many checks. Please wait a moment and try again.'),
    async (req, res) => {
      const userId = authOf(res).userId;
      const payment = await wallet.confirmTopup(userId, String(req.params.reference));
      res.json({ payment: toPaymentView(payment), wallet: { balanceKobo: await wallet.balance(userId), currency: 'NGN' } });
    },
  );

  return router;
}

/**
 * Paystack calls this when a payment succeeds. No user is signed in; the
 * request is trusted only because of its signature. Answers 200 quickly
 * once handled, and an error status if it should be retried.
 */
export function webhooksRouter(deps: { wallet: WalletService }): Router {
  const router = Router();
  router.post('/paystack', async (req, res) => {
    const signature = req.headers['x-paystack-signature'];
    await deps.wallet.handleWebhook(req.rawBody, typeof signature === 'string' ? signature : undefined);
    res.status(200).json({ received: true });
  });
  return router;
}
