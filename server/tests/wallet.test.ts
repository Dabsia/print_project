import { createHmac } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { PaystackClient, PaystackTransaction } from '../src/lib/paystack.js';
import { buildAuthApp, prisma, signUp, uploadPdf } from './authHelpers.js';
import { FRONTEND } from './helpers.js';

// Assembled at runtime so secret scanners don't mistake test keys for real ones.
const fakeKey = (body: string) => ['sk', 'test', body].join('_');
const SECRET = fakeKey('webhooksigningsecret');

/** Stands in for Paystack. Tests decide what each payment's outcome is. */
function fakePaystack() {
  const started: Parameters<PaystackClient['initialize']>[0][] = [];
  const outcomes = new Map<string, Partial<PaystackTransaction>>();
  let failInitialize = false;
  const client: PaystackClient = {
    async initialize(input) {
      if (failInitialize) throw new Error('network down');
      started.push(input);
      return { authorizationUrl: `https://checkout.paystack.test/${input.reference}` };
    },
    async verify(reference) {
      const start = started.find((s) => s.reference === reference);
      if (!start) return null;
      return {
        reference,
        status: 'ongoing',
        amountKobo: start.amountKobo,
        currency: 'NGN',
        paidAt: null,
        channel: null,
        ...outcomes.get(reference),
      };
    },
  };
  return {
    client,
    started,
    /** The student paid (or the payment ended some other way). */
    settle(reference: string, outcome: Partial<PaystackTransaction> = {}) {
      outcomes.set(reference, { status: 'success', paidAt: new Date(), channel: 'card', ...outcome });
    },
    breakInitialize() {
      failInitialize = true;
    },
  };
}

type App = ReturnType<typeof buildAuthApp>['app'];

async function setUp(options: { env?: Record<string, string>; paystack?: boolean } = {}) {
  const paystack = fakePaystack();
  const built = buildAuthApp({
    env: { PAYSTACK_SECRET_KEY: SECRET, ...options.env },
    paystack: options.paystack === false ? null : paystack.client,
  });
  const student = await signUp(built.app);
  return { ...built, paystack, token: student.accessToken, user: student.user, email: student.email };
}

const call = (app: App, token: string, method: 'get' | 'post', path: string) =>
  request(app)[method](`/api/v1${path}`).set('Origin', FRONTEND).set('Authorization', `Bearer ${token}`);

function startTopup(app: App, token: string, amountKobo: number, returnTo?: string) {
  return call(app, token, 'post', '/wallet/topups').send(returnTo ? { amountKobo, returnTo } : { amountKobo });
}

function verifyTopup(app: App, token: string, reference: string) {
  return call(app, token, 'post', `/wallet/topups/${reference}/verify`).send();
}

async function balanceOf(app: App, token: string): Promise<number> {
  return (await call(app, token, 'get', '/wallet')).body.wallet.balanceKobo;
}

/** Tops up through the whole flow: start, pay at "Paystack", come back. */
async function fund(ctx: Awaited<ReturnType<typeof setUp>>, amountKobo: number) {
  const started = await startTopup(ctx.app, ctx.token, amountKobo);
  ctx.paystack.settle(started.body.payment.reference);
  await verifyTopup(ctx.app, ctx.token, started.body.payment.reference);
}

function signedWebhook(app: App, payload: unknown, secret = SECRET) {
  const body = JSON.stringify(payload);
  return request(app)
    .post('/api/v1/webhooks/paystack')
    .set('Content-Type', 'application/json')
    .set('X-Paystack-Signature', createHmac('sha512', secret).update(body).digest('hex'))
    .send(body);
}

function chargeSuccess(reference: string, amountKobo: number) {
  return {
    event: 'charge.success',
    data: { reference, status: 'success', amount: amountKobo, currency: 'NGN', paid_at: new Date().toISOString(), channel: 'bank_transfer' },
  };
}

async function unpaidJob(ctx: Awaited<ReturnType<typeof setUp>>, pages = 4) {
  const doc = await uploadPdf(ctx.app, ctx.token, pages);
  const res = await call(ctx.app, ctx.token, 'post', '/print-jobs').send({
    colorMode: 'BW',
    paperSize: 'A4',
    copies: 1,
    doubleSided: false,
    items: [{ documentId: doc.id }],
  });
  return res.body.job as { id: string; totalKobo: number };
}

describe('the wallet', () => {
  it('starts empty, with the limits and whether top-ups work', async () => {
    const { app, token } = await setUp();
    const res = await call(app, token, 'get', '/wallet');
    expect(res.body).toEqual({
      wallet: { balanceKobo: 0, currency: 'NGN' },
      limits: { minTopupKobo: 10_000, maxTopupKobo: 5_000_000, maxBalanceKobo: 10_000_000 },
      paymentsEnabled: true,
    });
  });

  it('can never go below zero, even by a direct database change', async () => {
    const ctx = await setUp();
    await fund(ctx, 10_000);
    await expect(prisma.wallet.update({ where: { userId: ctx.user.id }, data: { balanceKobo: -1 } })).rejects.toThrow();
  });
});

describe('topping up', () => {
  it('starts a Paystack payment and sends the student to its checkout page', async () => {
    const { app, token, paystack, email } = await setUp();
    const res = await startTopup(app, token, 200_000, '/wallet');

    expect(res.status).toBe(201);
    const reference = res.body.payment.reference;
    expect(reference).toMatch(/^ysp_[0-9a-f]{32}$/);
    expect(res.body).toEqual({
      payment: expect.objectContaining({ reference, amountKobo: 200_000, status: 'PENDING', returnTo: '/wallet' }),
      authorizationUrl: `https://checkout.paystack.test/${reference}`,
    });
    expect(paystack.started[0]).toMatchObject({
      email,
      amountKobo: 200_000,
      reference,
      callbackUrl: `${FRONTEND}/wallet/topup-complete`,
    });
    // Nothing is credited until Paystack confirms.
    expect(await balanceOf(app, token)).toBe(0);
  });

  it('credits the wallet once Paystack confirms, and only once', async () => {
    const { app, token, paystack, user } = await setUp();
    const { body } = await startTopup(app, token, 150_000);
    const reference = body.payment.reference;

    // Back from Paystack before paying: still pending.
    const early = await verifyTopup(app, token, reference);
    expect(early.body.payment.status).toBe('PENDING');
    expect(early.body.wallet.balanceKobo).toBe(0);

    paystack.settle(reference);
    const [a, b] = await Promise.all([verifyTopup(app, token, reference), verifyTopup(app, token, reference)]);
    expect(a.body.payment.status).toBe('SUCCESS');
    expect(b.body.payment.status).toBe('SUCCESS');
    expect(await balanceOf(app, token)).toBe(150_000);

    const entries = await prisma.ledgerEntry.findMany({ where: { userId: user.id } });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ type: 'TOPUP', amountKobo: 150_000, balanceAfterKobo: 150_000 });
  });

  it("doesn't credit when Paystack's amount doesn't match", async () => {
    const { app, token, paystack } = await setUp();
    const { body } = await startTopup(app, token, 500_000);
    paystack.settle(body.payment.reference, { amountKobo: 10_000 });

    const res = await verifyTopup(app, token, body.payment.reference);
    expect(res.body.payment.status).toBe('FAILED');
    expect(await balanceOf(app, token)).toBe(0);
  });

  it('records failed payments without crediting', async () => {
    const { app, token, paystack } = await setUp();
    const { body } = await startTopup(app, token, 50_000);
    paystack.settle(body.payment.reference, { status: 'failed' });

    expect((await verifyTopup(app, token, body.payment.reference)).body.payment.status).toBe('FAILED');
    expect(await balanceOf(app, token)).toBe(0);
  });

  it('checks the amount limits', async () => {
    const { app, token } = await setUp();
    expect((await startTopup(app, token, 5_000)).body.error.code).toBe('INVALID_AMOUNT');
    expect((await startTopup(app, token, 5_000_100)).body.error.code).toBe('INVALID_AMOUNT');
    expect((await startTopup(app, token, 100.5)).status).toBe(400);
    expect((await startTopup(app, token, -100)).status).toBe(400);
  });

  it('keeps the wallet under its maximum balance', async () => {
    const ctx = await setUp({ env: { WALLET_MAX_BALANCE_NAIRA: '1000', WALLET_MAX_TOPUP_NAIRA: '1000' } });
    await fund(ctx, 80_000);
    const res = await startTopup(ctx.app, ctx.token, 30_000);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'WALLET_LIMIT', message: expect.stringContaining('N200.00 more') });
  });

  it('only returns students to pages of this app', async () => {
    const { app, token } = await setUp();
    for (const returnTo of ['https://evil.example', '//evil.example', '/wallet?next=https://evil.example', '/admin']) {
      expect((await startTopup(app, token, 10_000, returnTo)).status).toBe(400);
    }
  });

  it('says so clearly when Paystack is not set up or unreachable', async () => {
    const off = await setUp({ paystack: false });
    const disabled = await startTopup(off.app, off.token, 10_000);
    expect(disabled.status).toBe(503);
    expect(disabled.body.error.code).toBe('PAYMENTS_UNAVAILABLE');
    expect((await call(off.app, off.token, 'get', '/wallet')).body.paymentsEnabled).toBe(false);

    const down = await setUp();
    down.paystack.breakInitialize();
    const res = await startTopup(down.app, down.token, 10_000);
    expect(res.status).toBe(502);
    expect(await prisma.payment.findFirst({ where: { userId: down.user.id } })).toMatchObject({ status: 'FAILED' });
  });

  it("can't check someone else's payment", async () => {
    const { app, token } = await setUp();
    const other = await signUp(app);
    const { body } = await startTopup(app, token, 10_000);
    const res = await verifyTopup(app, other.accessToken, body.payment.reference);
    expect(res.status).toBe(404);
    expect((await verifyTopup(app, token, 'not-a-reference')).status).toBe(404);
  });
});

describe('the Paystack webhook', () => {
  it('credits a payment when Paystack says it succeeded', async () => {
    const { app, token } = await setUp();
    const { body } = await startTopup(app, token, 300_000);

    const res = await signedWebhook(app, chargeSuccess(body.payment.reference, 300_000));
    expect(res.status).toBe(200);
    expect(await balanceOf(app, token)).toBe(300_000);

    // Paystack retries webhooks; a repeat changes nothing.
    await signedWebhook(app, chargeSuccess(body.payment.reference, 300_000));
    expect(await balanceOf(app, token)).toBe(300_000);
  });

  it('refuses anything not signed with our Paystack key', async () => {
    const { app, token } = await setUp();
    const { body } = await startTopup(app, token, 300_000);

    const forged = await signedWebhook(app, chargeSuccess(body.payment.reference, 300_000), fakeKey('someoneelseskey'));
    expect(forged.status).toBe(401);
    const unsigned = await request(app)
      .post('/api/v1/webhooks/paystack')
      .send(chargeSuccess(body.payment.reference, 300_000));
    expect(unsigned.status).toBe(401);
    expect(await balanceOf(app, token)).toBe(0);
  });

  it('ignores other events and payments that are not ours', async () => {
    const { app, token } = await setUp();
    const { body } = await startTopup(app, token, 10_000);
    expect((await signedWebhook(app, { event: 'transfer.success', data: {} })).status).toBe(200);
    expect((await signedWebhook(app, chargeSuccess('ysp_' + '0'.repeat(32), 10_000))).status).toBe(200);
    expect((await signedWebhook(app, chargeSuccess('someone-elses-ref', 10_000))).status).toBe(200);
    expect(await balanceOf(app, token)).toBe(0);
    void body;
  });

  it('credits once when the webhook and the return page arrive together', async () => {
    const { app, token, paystack } = await setUp();
    const { body } = await startTopup(app, token, 70_000);
    paystack.settle(body.payment.reference);

    await Promise.all([
      signedWebhook(app, chargeSuccess(body.payment.reference, 70_000)),
      verifyTopup(app, token, body.payment.reference),
      signedWebhook(app, chargeSuccess(body.payment.reference, 70_000)),
    ]);
    expect(await balanceOf(app, token)).toBe(70_000);
  });
});

describe('payments nobody came back for', () => {
  it('are checked with Paystack later, and given up on after two days', async () => {
    const { app, token, paystack, wallet } = await setUp();
    const paid = (await startTopup(app, token, 20_000)).body.payment.reference;
    const forgotten = (await startTopup(app, token, 30_000)).body.payment.reference;
    paystack.settle(paid);
    await prisma.payment.update({ where: { reference: paid }, data: { createdAt: new Date(Date.now() - 10 * 60_000) } });
    await prisma.payment.update({ where: { reference: forgotten }, data: { createdAt: new Date(Date.now() - 49 * 3_600_000) } });

    await wallet.reconcilePending();

    expect(await balanceOf(app, token)).toBe(20_000);
    expect((await prisma.payment.findUniqueOrThrow({ where: { reference: forgotten } })).status).toBe('ABANDONED');
  });
});

describe('paying for print jobs', () => {
  it('refuses when the wallet is short, saying by how much', async () => {
    const ctx = await setUp();
    const job = await unpaidJob(ctx, 4); // 4 pages x N50 = N200
    await fund(ctx, 15_000);

    const res = await call(ctx.app, ctx.token, 'post', `/print-jobs/${job.id}/pay`).send();
    expect(res.status).toBe(402);
    expect(res.body.error).toMatchObject({
      code: 'INSUFFICIENT_FUNDS',
      details: { balanceKobo: 15_000, requiredKobo: 20_000, shortfallKobo: 5_000 },
    });
    expect(await balanceOf(ctx.app, ctx.token)).toBe(15_000);
  });

  it('takes the money, queues the job and gives a collection code', async () => {
    const ctx = await setUp();
    const job = await unpaidJob(ctx, 4);
    await fund(ctx, 50_000);

    const res = await call(ctx.app, ctx.token, 'post', `/print-jobs/${job.id}/pay`).send();

    expect(res.status).toBe(200);
    expect(res.body.wallet.balanceKobo).toBe(30_000);
    expect(res.body.job).toMatchObject({ status: 'QUEUED', collectionCode: expect.stringMatching(/^\d{7}$/) });
    expect(res.body.job.paidAt).not.toBeNull();
    const entry = await prisma.ledgerEntry.findFirstOrThrow({ where: { jobId: job.id } });
    expect(entry).toMatchObject({ type: 'JOB_PAYMENT', amountKobo: -20_000, balanceAfterKobo: 30_000 });
  });

  it('charges once however many times Pay is pressed', async () => {
    const ctx = await setUp();
    const job = await unpaidJob(ctx, 4);
    await fund(ctx, 100_000);

    const results = await Promise.all(
      Array.from({ length: 4 }, () => call(ctx.app, ctx.token, 'post', `/print-jobs/${job.id}/pay`).send()),
    );
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(results.map((r) => r.body.job.collectionCode)).size).toBe(1);
    expect(await balanceOf(ctx.app, ctx.token)).toBe(80_000);
    expect(await prisma.ledgerEntry.count({ where: { jobId: job.id } })).toBe(1);
  });

  it("can't spend the same money on two jobs at once", async () => {
    const ctx = await setUp();
    const first = await unpaidJob(ctx, 4);
    const second = await unpaidJob(ctx, 4);
    await fund(ctx, 30_000); // enough for one N200 job, not two

    const results = await Promise.all([
      call(ctx.app, ctx.token, 'post', `/print-jobs/${first.id}/pay`).send(),
      call(ctx.app, ctx.token, 'post', `/print-jobs/${second.id}/pay`).send(),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 402]);
    expect(await balanceOf(ctx.app, ctx.token)).toBe(10_000);
  });

  it("won't pay for expired, cancelled or someone else's jobs", async () => {
    const ctx = await setUp();
    await fund(ctx, 100_000);
    const expired = await unpaidJob(ctx);
    await prisma.printJob.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const cancelled = await unpaidJob(ctx);
    await call(ctx.app, ctx.token, 'post', `/print-jobs/${cancelled.id}/cancel`).send();
    const other = await signUp(ctx.app);

    expect((await call(ctx.app, ctx.token, 'post', `/print-jobs/${expired.id}/pay`).send()).body.error.code).toBe('JOB_NOT_PAYABLE');
    expect((await call(ctx.app, ctx.token, 'post', `/print-jobs/${cancelled.id}/pay`).send()).body.error.code).toBe('JOB_NOT_PAYABLE');
    expect((await call(ctx.app, other.accessToken, 'post', `/print-jobs/${expired.id}/pay`).send()).status).toBe(404);
    expect(await balanceOf(ctx.app, ctx.token)).toBe(100_000);
  });

  it('refunds a paid job that is cancelled before printing, once', async () => {
    const ctx = await setUp();
    const job = await unpaidJob(ctx, 4);
    await fund(ctx, 20_000);
    await call(ctx.app, ctx.token, 'post', `/print-jobs/${job.id}/pay`).send();
    expect(await balanceOf(ctx.app, ctx.token)).toBe(0);

    const [a, b] = await Promise.all([
      call(ctx.app, ctx.token, 'post', `/print-jobs/${job.id}/cancel`).send(),
      call(ctx.app, ctx.token, 'post', `/print-jobs/${job.id}/cancel`).send(),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const cancelled = (a.status === 200 ? a : b).body.job;
    expect(cancelled).toMatchObject({ status: 'CANCELLED', collectionCode: null });
    expect(await balanceOf(ctx.app, ctx.token)).toBe(20_000);

    const history = (await call(ctx.app, ctx.token, 'get', '/wallet/transactions').send()).body.transactions;
    expect(history.map((t: { type: string; amountKobo: number }) => [t.type, t.amountKobo])).toEqual([
      ['REFUND', 20_000],
      ['JOB_PAYMENT', -20_000],
      ['TOPUP', 20_000],
    ]);
  });
});

describe('transaction history', () => {
  it('lists only your own entries, newest first, a page at a time', async () => {
    const ctx = await setUp();
    const other = await setUp();
    await fund(ctx, 10_000);
    await fund(ctx, 20_000);
    await fund(ctx, 30_000);
    await fund(other, 99_900);

    const first = await call(ctx.app, ctx.token, 'get', '/wallet/transactions?limit=2').send();
    expect(first.body.transactions.map((t: { amountKobo: number }) => t.amountKobo)).toEqual([30_000, 20_000]);
    expect(first.body.transactions[0]).toMatchObject({
      type: 'TOPUP',
      balanceAfterKobo: 60_000,
      description: 'Wallet top-up via Paystack',
      paymentReference: expect.stringMatching(/^ysp_/),
    });
    const second = await call(ctx.app, ctx.token, 'get', `/wallet/transactions?limit=2&cursor=${first.body.nextCursor}`).send();
    expect(second.body.transactions.map((t: { amountKobo: number }) => t.amountKobo)).toEqual([10_000]);
    expect(second.body.nextCursor).toBeNull();
  });
});
