import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../../lib/prisma.js';
import type { AccessTokens } from '../../lib/tokens.js';
import { authOf, requireAuth } from '../../middleware/requireAuth.js';
import { validate } from '../../middleware/validate.js';
import { CURRENCY, PRICE_PER_PAGE_KOBO } from './pricing.js';
import type { WalletService } from '../wallet/walletService.js';
import { jobBody, toJobView, type JobInput, type PrintJobService } from './printJobService.js';

const listQuery = z.strictObject({
  cursor: z.uuid('is not a valid job ID').optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export function printJobsRouter(deps: {
  prisma: PrismaClient;
  tokens: AccessTokens;
  jobs: PrintJobService;
  wallet: WalletService;
}): Router {
  const { jobs, wallet } = deps;
  const router = Router();
  router.use(requireAuth(deps.tokens, deps.prisma));

  const input = (res: { locals: { validated?: { body?: unknown } } }) => res.locals.validated?.body as JobInput;

  router.get('/pricing', (_req, res) => {
    res.json({ currency: CURRENCY, pricePerPageKobo: PRICE_PER_PAGE_KOBO });
  });

  /** The price a job would cost, without creating it. The configure page calls this as settings change. */
  router.post('/quote', validate({ body: jobBody }), async (_req, res) => {
    res.json({ quote: await jobs.quote(authOf(res).userId, input(res)) });
  });

  router.post('/', validate({ body: jobBody }), async (req, res) => {
    const key = req.headers['idempotency-key'];
    const { job, created } = await jobs.create(
      authOf(res).userId,
      input(res),
      typeof key === 'string' ? key : undefined,
    );
    res.status(created ? 201 : 200).json({ job: toJobView(job) });
  });

  router.get('/', validate({ query: listQuery }), async (_req, res) => {
    const query = res.locals.validated?.query as z.infer<typeof listQuery>;
    const page = await jobs.list(authOf(res).userId, query);
    res.json({ jobs: page.jobs.map((job) => toJobView(job)), nextCursor: page.nextCursor });
  });

  router.get('/:id', async (req, res) => {
    res.json({ job: toJobView(await jobs.get(authOf(res).userId, req.params.id)) });
  });

  /** Pays from the wallet. Paying for a job that's already paid returns it unchanged. */
  router.post('/:id/pay', async (req, res) => {
    const userId = authOf(res).userId;
    const job = await wallet.payForJob(userId, req.params.id);
    res.json({ job: toJobView(job), wallet: { balanceKobo: await wallet.balance(userId), currency: 'NGN' } });
  });

  router.post('/:id/cancel', async (req, res) => {
    res.json({ job: toJobView(await jobs.cancel(authOf(res).userId, req.params.id)) });
  });

  return router;
}
