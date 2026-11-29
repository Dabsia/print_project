import { randomInt, randomUUID } from 'node:crypto';
import { Prisma, type LedgerEntry, type Payment } from '../../generated/prisma/client.js';
import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import {
  isValidPaystackSignature,
  toTransaction,
  transactionData,
  type PaystackClient,
  type PaystackTransaction,
} from '../../lib/paystack.js';
import type { PrismaClient } from '../../lib/prisma.js';
import { jobInclude, type JobWithItems } from '../printJobs/printJobService.js';
import { creditWallet, debitWallet } from './ledger.js';
import { formatNaira } from './money.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** Payments still pending after this are given up on. Bank transfers can take a while. */
const ABANDON_AFTER_MS = 48 * HOUR_MS;
/** Give the student time to finish paying before we start asking Paystack. */
const RECONCILE_AFTER_MS = 5 * MINUTE_MS;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PAYMENT_REFERENCE = /^ysp_[0-9a-f]{32}$/;

export interface WalletServiceDeps {
  prisma: PrismaClient;
  logger: Logger;
  /** Null when no Paystack key is set: top-ups are switched off, paying from the wallet still works. */
  paystack: PaystackClient | null;
  paystackSecretKey: string | null;
  appUrl: string;
  minTopupKobo: number;
  maxTopupKobo: number;
  maxBalanceKobo: number;
}

/** Thrown inside a payment when another request paid the same job first. */
class PaidElsewhere extends Error {}

function jobNotFound(): AppError {
  return new AppError(404, 'JOB_NOT_FOUND', 'This print job could not be found.');
}

/** A 7-digit code, as shown on the job page and typed in at a printer. */
function newCollectionCode(): string {
  return String(randomInt(1_000_000, 10_000_000));
}

/**
 * The wallet: topping up through Paystack, paying for print jobs, and
 * refunds. Credit is only ever added after Paystack itself confirms a
 * payment (through its API or a signed webhook), never because the browser
 * says it worked. Every change to a balance is saved together with a ledger
 * entry, in one transaction.
 */
export class WalletService {
  constructor(private readonly deps: WalletServiceDeps) {}

  get limits() {
    return {
      minTopupKobo: this.deps.minTopupKobo,
      maxTopupKobo: this.deps.maxTopupKobo,
      maxBalanceKobo: this.deps.maxBalanceKobo,
    };
  }

  get paymentsEnabled(): boolean {
    return this.deps.paystack !== null;
  }

  async balance(userId: string): Promise<number> {
    return (await this.deps.prisma.wallet.findUnique({ where: { userId } }))?.balanceKobo ?? 0;
  }

  async entries(userId: string, options: { cursor?: string | undefined; limit: number }) {
    const entries = await this.deps.prisma.ledgerEntry.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: options.limit + 1,
      ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
      include: { payment: { select: { reference: true } } },
    });
    const hasMore = entries.length > options.limit;
    const page = hasMore ? entries.slice(0, options.limit) : entries;
    return { entries: page, nextCursor: hasMore ? page[page.length - 1]!.id : null };
  }

  // --- Topping up ---

  async startTopup(user: { id: string; email: string }, amountKobo: number, returnTo: string | undefined) {
    const { prisma, paystack } = this.deps;
    if (!paystack) {
      throw new AppError(503, 'PAYMENTS_UNAVAILABLE', "Topping up isn't available right now. Please try again later.");
    }
    const { minTopupKobo, maxTopupKobo, maxBalanceKobo } = this.deps;
    if (amountKobo < minTopupKobo || amountKobo > maxTopupKobo) {
      throw new AppError(
        400,
        'INVALID_AMOUNT',
        `You can top up between ${formatNaira(minTopupKobo)} and ${formatNaira(maxTopupKobo)} at a time.`,
      );
    }
    const balance = await this.balance(user.id);
    if (balance + amountKobo > maxBalanceKobo) {
      throw new AppError(
        409,
        'WALLET_LIMIT',
        `Your wallet can hold up to ${formatNaira(maxBalanceKobo)}. You can add up to ${formatNaira(Math.max(0, maxBalanceKobo - balance))} more.`,
      );
    }

    const reference = `ysp_${randomUUID().replaceAll('-', '')}`;
    const payment = await prisma.payment.create({
      data: { userId: user.id, reference, amountKobo, returnTo: returnTo ?? null },
    });

    try {
      const { authorizationUrl } = await paystack.initialize({
        email: user.email,
        amountKobo,
        reference,
        callbackUrl: `${this.deps.appUrl}/wallet/topup-complete`,
        cancelUrl: `${this.deps.appUrl}/wallet/topup-complete?reference=${reference}`,
        metadata: { purpose: 'wallet_topup', paymentId: payment.id },
      });
      return { payment, authorizationUrl };
    } catch (err) {
      this.deps.logger.error({ err, paymentId: payment.id }, 'could not start Paystack payment');
      await prisma.payment.update({ where: { id: payment.id }, data: { status: 'FAILED' } });
      throw new AppError(502, 'PAYMENT_PROVIDER_ERROR', "We couldn't reach Paystack. Please try again in a moment.");
    }
  }

  /**
   * Called when the student comes back from Paystack. Asks Paystack what
   * happened and credits the wallet if the payment went through.
   */
  async confirmTopup(userId: string, reference: string): Promise<Payment> {
    if (!PAYMENT_REFERENCE.test(reference)) throw this.paymentNotFound();
    const payment = await this.deps.prisma.payment.findFirst({ where: { reference, userId } });
    if (!payment) throw this.paymentNotFound();
    if (payment.status === 'SUCCESS' || payment.status === 'FAILED' || !this.deps.paystack) return payment;

    let transaction: PaystackTransaction | null;
    try {
      transaction = await this.deps.paystack.verify(reference);
    } catch (err) {
      this.deps.logger.warn({ err, paymentId: payment.id }, 'could not check payment with Paystack');
      // Still pending as far as we know; the student can check again, and the timer will too.
      return payment;
    }
    return this.apply(payment, transaction);
  }

  private paymentNotFound(): AppError {
    return new AppError(404, 'PAYMENT_NOT_FOUND', 'This payment could not be found.');
  }

  /** Records what Paystack says happened. Safe to call any number of times. */
  private async apply(payment: Payment, transaction: PaystackTransaction | null): Promise<Payment> {
    const { prisma, logger } = this.deps;
    if (!transaction) return payment;

    if (transaction.status === 'success') {
      if (transaction.amountKobo !== payment.amountKobo || transaction.currency !== payment.currency) {
        logger.error(
          { paymentId: payment.id, expected: payment.amountKobo, got: transaction.amountKobo, currency: transaction.currency },
          'Paystack amount does not match the top-up; not crediting',
        );
        await prisma.payment.updateMany({ where: { id: payment.id, status: { in: ['PENDING', 'ABANDONED'] } }, data: { status: 'FAILED' } });
        return prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      }
      await this.credit(payment, transaction);
    } else if (transaction.status === 'failed' || transaction.status === 'reversed') {
      await prisma.payment.updateMany({ where: { id: payment.id, status: 'PENDING' }, data: { status: 'FAILED' } });
    }
    // Anything else (abandoned, ongoing, pending...) may still complete, so it stays pending.
    return prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
  }

  private async credit(payment: Payment, transaction: PaystackTransaction): Promise<void> {
    try {
      await this.deps.prisma.$transaction(async (tx) => {
        // Only the first confirmation (webhook, return page or timer) gets past this.
        const { count } = await tx.payment.updateMany({
          where: { id: payment.id, status: { in: ['PENDING', 'ABANDONED'] } },
          data: { status: 'SUCCESS', paidAt: transaction.paidAt ?? new Date(), channel: transaction.channel },
        });
        if (count === 0) return;
        await creditWallet(tx, {
          userId: payment.userId,
          amountKobo: payment.amountKobo,
          type: 'TOPUP',
          description: 'Wallet top-up via Paystack',
          paymentId: payment.id,
        });
      });
    } catch (err) {
      // Another confirmation credited it at the same moment; the ledger's unique key stopped a second credit.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return;
      throw err;
    }
  }

  /**
   * Paystack's webhook. The signature proves it came from Paystack; anything
   * unsigned or wrongly signed is refused. Events for payments that aren't
   * ours are ignored.
   */
  async handleWebhook(rawBody: Buffer | undefined, signature: string | undefined): Promise<void> {
    const secret = this.deps.paystackSecretKey;
    if (!secret || !rawBody || !isValidPaystackSignature(rawBody, signature, secret)) {
      throw new AppError(401, 'INVALID_SIGNATURE', 'Invalid webhook signature');
    }
    let event: { event?: unknown; data?: unknown };
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Request body is not valid JSON');
    }
    if (event.event !== 'charge.success') return;

    const parsed = transactionData.safeParse(event.data);
    if (!parsed.success || !PAYMENT_REFERENCE.test(parsed.data.reference)) return;
    const payment = await this.deps.prisma.payment.findUnique({ where: { reference: parsed.data.reference } });
    if (!payment) return;
    await this.apply(payment, toTransaction(parsed.data));
  }

  /**
   * Catches payments whose webhook never arrived and whose student never came
   * back (closed the tab). Runs on a timer.
   */
  async reconcilePending(batchSize = 50): Promise<{ checked: number; abandoned: number }> {
    const { prisma, paystack } = this.deps;
    const now = Date.now();
    const { count: abandoned } = await prisma.payment.updateMany({
      where: { status: 'PENDING', createdAt: { lt: new Date(now - ABANDON_AFTER_MS) } },
      data: { status: 'ABANDONED' },
    });
    if (!paystack) return { checked: 0, abandoned };

    const pending = await prisma.payment.findMany({
      where: { status: 'PENDING', createdAt: { lt: new Date(now - RECONCILE_AFTER_MS) } },
      orderBy: { createdAt: 'asc' },
      take: batchSize,
    });
    for (const payment of pending) {
      try {
        await this.apply(payment, await paystack.verify(payment.reference));
      } catch (err) {
        this.deps.logger.warn({ err, paymentId: payment.id }, 'could not reconcile payment; will retry');
      }
    }
    return { checked: pending.length, abandoned };
  }

  // --- Paying for print jobs ---

  /**
   * Pays for a job from the wallet and gives it a collection code. Paying
   * again for a job already paid returns it unchanged, so a double-click
   * never charges twice.
   */
  async payForJob(userId: string, jobId: string): Promise<JobWithItems> {
    if (!UUID.test(jobId)) throw jobNotFound();
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.deps.prisma.$transaction(async (tx) => {
          const job = await tx.printJob.findFirst({ where: { id: jobId, userId } });
          if (!job) throw jobNotFound();
          if (job.paidAt) return tx.printJob.findUniqueOrThrow({ where: { id: job.id }, include: jobInclude });
          if (job.status !== 'AWAITING_PAYMENT' || job.expiresAt <= new Date()) {
            throw new AppError(409, 'JOB_NOT_PAYABLE', 'This print job can no longer be paid for. Create it again to print.');
          }

          await debitWallet(tx, {
            userId,
            amountKobo: job.totalKobo,
            type: 'JOB_PAYMENT',
            description: `Print job #${job.id.slice(-8).toUpperCase()}`,
            jobId: job.id,
          });
          // Re-checks the status, so if two payments race, the second one is rolled back.
          const { count } = await tx.printJob.updateMany({
            where: { id: job.id, status: 'AWAITING_PAYMENT', expiresAt: { gt: new Date() } },
            data: { status: 'QUEUED', paidAt: new Date(), collectionCode: newCollectionCode() },
          });
          if (count === 0) throw new PaidElsewhere();
          return tx.printJob.findUniqueOrThrow({ where: { id: job.id }, include: jobInclude });
        });
      } catch (err) {
        if (err instanceof PaidElsewhere) {
          // Our charge was rolled back; hand back the job as the other request left it.
          const job = await this.deps.prisma.printJob.findFirstOrThrow({ where: { id: jobId, userId }, include: jobInclude });
          if (job.paidAt) return job;
          throw new AppError(409, 'JOB_NOT_PAYABLE', 'This print job can no longer be paid for.');
        }
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && attempt < 4) {
          // Either the collection code was already taken (try another), or the same job was paid
          // at the same moment (the retry then finds it paid and returns it).
          continue;
        }
        throw err;
      }
    }
  }
}

export function toLedgerView(entry: LedgerEntry & { payment: { reference: string } | null }) {
  return {
    id: entry.id,
    type: entry.type,
    amountKobo: entry.amountKobo,
    balanceAfterKobo: entry.balanceAfterKobo,
    description: entry.description,
    jobId: entry.jobId,
    paymentReference: entry.payment?.reference ?? null,
    createdAt: entry.createdAt.toISOString(),
  };
}

export function toPaymentView(payment: Payment) {
  return {
    reference: payment.reference,
    amountKobo: payment.amountKobo,
    currency: payment.currency,
    status: payment.status,
    returnTo: payment.returnTo,
    createdAt: payment.createdAt.toISOString(),
    paidAt: payment.paidAt?.toISOString() ?? null,
  };
}
