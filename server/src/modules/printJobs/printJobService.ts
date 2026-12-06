import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { ColorMode, PaperSize } from '../../generated/prisma/enums.js';
import { AppError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { PrismaClient } from '../../lib/prisma.js';
import { visibleDocuments } from '../documents/documentService.js';
import { creditWallet } from '../wallet/ledger.js';
import { CURRENCY, PageRangeError, parsePageRange, priceJob, type Price } from './pricing.js';

const HOUR_MS = 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_DOCUMENTS_PER_JOB = 20;

export const jobBody = z
  .strictObject({
    items: z
      .array(
        z.strictObject({
          documentId: z.uuid('is not a valid document ID'),
          pageRange: z.string().max(100, 'is too long').optional(),
        }),
      )
      .min(1, 'add at least one document')
      .max(MAX_DOCUMENTS_PER_JOB, `can have up to ${MAX_DOCUMENTS_PER_JOB} documents`),
    colorMode: z.enum(ColorMode),
    paperSize: z.enum(PaperSize),
    copies: z.number().int('must be a whole number').min(1, 'must be at least 1').max(100, 'can be at most 100'),
    doubleSided: z.boolean(),
  })
  .superRefine((body, ctx) => {
    const seen = new Set<string>();
    body.items.forEach((item, index) => {
      if (seen.has(item.documentId)) {
        ctx.addIssue({ code: 'custom', path: ['items', index, 'documentId'], message: 'is already in this job' });
      }
      seen.add(item.documentId);
    });
  });

export type JobInput = z.infer<typeof jobBody>;

const SAFE_IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,64}$/;

export const jobInclude = {
  items: {
    orderBy: { position: 'asc' },
    include: { document: { select: { deletedAt: true, expiresAt: true } } },
  },
  printer: { select: { code: true, name: true } },
} satisfies Prisma.PrintJobInclude;

export type JobWithItems = Prisma.PrintJobGetPayload<{ include: typeof jobInclude }>;

interface PreparedItem {
  documentId: string;
  position: number;
  documentName: string;
  contentType: string;
  sizeBytes: number;
  documentPageCount: number;
  pageRange: string | null;
  pagesSelected: number;
}

export interface PrintJobServiceDeps {
  prisma: PrismaClient;
  logger: Logger;
  /** How long a student has to pay before an unpaid job expires. */
  unpaidJobTtlHours: number;
  maxUnpaidJobs: number;
}

function notFound(): AppError {
  return new AppError(404, 'JOB_NOT_FOUND', 'This print job could not be found.');
}

/**
 * Creating, pricing, listing and cancelling print jobs. The price always
 * comes from the server's page counts and price table; nothing the browser
 * says about pages or money is used.
 */
export class PrintJobService {
  constructor(private readonly deps: PrintJobServiceDeps) {}

  /** Checks the documents and page ranges, and works out the price. */
  private async prepare(userId: string, input: JobInput): Promise<{ items: PreparedItem[]; price: Price; documentsExpireAt: Date }> {
    const ids = input.items.map((item) => item.documentId);
    const docs = await this.deps.prisma.document.findMany({ where: { id: { in: ids }, ...visibleDocuments(userId) } });
    const byId = new Map(docs.map((doc) => [doc.id, doc]));

    const missing: { location: string; path: string; message: string }[] = [];
    const badRanges: { location: string; path: string; message: string }[] = [];
    const items: PreparedItem[] = [];

    input.items.forEach((item, index) => {
      const doc = byId.get(item.documentId);
      if (!doc) {
        missing.push({
          location: 'body',
          path: `items.${index}.documentId`,
          message: 'This document no longer exists. It may have been deleted or expired.',
        });
        return;
      }
      try {
        const range = parsePageRange(item.pageRange, doc.pageCount);
        items.push({
          documentId: doc.id,
          position: index,
          documentName: doc.name,
          contentType: doc.contentType,
          sizeBytes: doc.sizeBytes,
          documentPageCount: doc.pageCount,
          pageRange: range.normalized,
          pagesSelected: range.pages,
        });
      } catch (err) {
        if (!(err instanceof PageRangeError)) throw err;
        badRanges.push({ location: 'body', path: `items.${index}.pageRange`, message: err.message });
      }
    });

    if (missing.length > 0) {
      throw new AppError(
        422,
        'DOCUMENT_UNAVAILABLE',
        'One of the documents in this job no longer exists. Remove it and try again.',
        [...missing, ...badRanges],
      );
    }
    if (badRanges.length > 0) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Check the page ranges', badRanges);
    }

    const documentsExpireAt = new Date(Math.min(...docs.map((doc) => doc.expiresAt.getTime())));
    return { items, price: priceJob(items, input), documentsExpireAt };
  }

  async quote(userId: string, input: JobInput) {
    const { items, price } = await this.prepare(userId, input);
    return {
      ...price,
      currency: CURRENCY,
      items: items.map((item) => ({
        documentId: item.documentId,
        pageRange: item.pageRange,
        pagesSelected: item.pagesSelected,
      })),
    };
  }

  /**
   * Creates a job. With an idempotency key, sending the same request again
   * (a double-click, or a retry after a dropped connection) returns the job
   * already created instead of making a second one.
   */
  async create(userId: string, input: JobInput, idempotencyKey?: string): Promise<{ job: JobWithItems; created: boolean }> {
    const { prisma } = this.deps;
    if (idempotencyKey !== undefined && !SAFE_IDEMPOTENCY_KEY.test(idempotencyKey)) {
      throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must be 8-64 letters, digits, - or _.');
    }
    const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');

    if (idempotencyKey) {
      const existing = await this.findByKey(userId, idempotencyKey);
      if (existing) return { job: this.sameRequestOrThrow(existing, requestHash), created: false };
    }

    const unpaid = await prisma.printJob.count({
      where: { userId, status: 'AWAITING_PAYMENT', expiresAt: { gt: new Date() } },
    });
    if (unpaid >= this.deps.maxUnpaidJobs) {
      throw new AppError(
        409,
        'TOO_MANY_UNPAID_JOBS',
        `You have ${unpaid} unpaid print jobs. Pay for or cancel some before creating more.`,
      );
    }

    const { items, price, documentsExpireAt } = await this.prepare(userId, input);
    const paymentDeadline = new Date(Date.now() + this.deps.unpaidJobTtlHours * HOUR_MS);

    try {
      const job = await prisma.printJob.create({
        data: {
          userId,
          colorMode: input.colorMode,
          paperSize: input.paperSize,
          copies: input.copies,
          doubleSided: input.doubleSided,
          ...price,
          currency: CURRENCY,
          idempotencyKey: idempotencyKey ?? null,
          requestHash,
          // A job can't outlive the files it prints.
          expiresAt: documentsExpireAt < paymentDeadline ? documentsExpireAt : paymentDeadline,
          items: { create: items },
        },
        include: jobInclude,
      });
      return { job, created: true };
    } catch (err) {
      // Two identical requests arrived at once; the other one won.
      if (idempotencyKey && err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const existing = await this.findByKey(userId, idempotencyKey);
        if (existing) return { job: this.sameRequestOrThrow(existing, requestHash), created: false };
      }
      throw err;
    }
  }

  private findByKey(userId: string, idempotencyKey: string) {
    return this.deps.prisma.printJob.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
      include: jobInclude,
    });
  }

  private sameRequestOrThrow(job: JobWithItems, requestHash: string): JobWithItems {
    if (job.requestHash !== requestHash) {
      throw new AppError(
        422,
        'IDEMPOTENCY_KEY_REUSED',
        'This request key was already used for a different print job. Refresh the page and try again.',
      );
    }
    return job;
  }

  /** Newest first, a page at a time. Pass the last job's ID as the cursor for the next page. */
  async list(userId: string, options: { cursor?: string | undefined; limit: number }) {
    const jobs = await this.deps.prisma.printJob.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: options.limit + 1,
      ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {}),
      include: jobInclude,
    });
    const hasMore = jobs.length > options.limit;
    const page = hasMore ? jobs.slice(0, options.limit) : jobs;
    return { jobs: page, nextCursor: hasMore ? page[page.length - 1]!.id : null };
  }

  async get(userId: string, id: string): Promise<JobWithItems> {
    if (!UUID.test(id)) throw notFound();
    const job = await this.deps.prisma.printJob.findFirst({ where: { id, userId }, include: jobInclude });
    if (!job) throw notFound();
    return job;
  }

  /**
   * Cancels a job that hasn't started printing. If it was paid for, the money
   * goes straight back to the wallet (once: the ledger allows one refund per job).
   */
  async cancel(userId: string, id: string): Promise<JobWithItems> {
    const job = await this.get(userId, id);
    const now = new Date();
    await this.deps.prisma.$transaction(async (tx) => {
      const { count } = await tx.printJob.updateMany({
        where: {
          id: job.id,
          OR: [{ status: 'AWAITING_PAYMENT', expiresAt: { gt: now } }, { status: 'QUEUED' }],
        },
        data: { status: 'CANCELLED', cancelledAt: now, collectionCode: null },
      });
      if (count === 0) {
        throw new AppError(409, 'JOB_NOT_CANCELLABLE', 'This print job can no longer be cancelled.');
      }
      if (job.paidAt) {
        await creditWallet(tx, {
          userId,
          amountKobo: job.totalKobo,
          type: 'REFUND',
          description: `Refund: cancelled print job #${job.id.slice(-8).toUpperCase()}`,
          jobId: job.id,
        });
      }
    });
    return this.get(userId, id);
  }

  /** Marks unpaid jobs past their deadline as expired. Runs on a timer. */
  async expireUnpaid(): Promise<number> {
    const { count } = await this.deps.prisma.printJob.updateMany({
      where: { status: 'AWAITING_PAYMENT', expiresAt: { lte: new Date() } },
      data: { status: 'EXPIRED' },
    });
    return count;
  }
}

/** The only shape a print job is sent to the client in. */
export function toJobView(job: JobWithItems, now = new Date()) {
  // Between the deadline passing and the cleanup timer running, still show it as expired.
  const status = job.status === 'AWAITING_PAYMENT' && job.expiresAt <= now ? 'EXPIRED' : job.status;
  return {
    id: job.id,
    reference: job.id.slice(-8).toUpperCase(),
    status,
    colorMode: job.colorMode,
    paperSize: job.paperSize,
    copies: job.copies,
    doubleSided: job.doubleSided,
    pagesPerCopy: job.pagesPerCopy,
    totalPages: job.totalPages,
    sheets: job.sheets,
    unitPriceKobo: job.unitPriceKobo,
    totalKobo: job.totalKobo,
    currency: job.currency,
    createdAt: job.createdAt.toISOString(),
    expiresAt: job.expiresAt.toISOString(),
    cancelledAt: job.cancelledAt?.toISOString() ?? null,
    paidAt: job.paidAt?.toISOString() ?? null,
    /** Only while the job is waiting to be collected. */
    collectionCode: job.status === 'QUEUED' || job.status === 'PRINTING' ? job.collectionCode : null,
    /** The printer it was sent to from the printer's screen, once sent. */
    printer: job.printer ? { code: job.printer.code, name: job.printer.name } : null,
    releasedAt: job.releasedAt?.toISOString() ?? null,
    printedAt: job.printedAt?.toISOString() ?? null,
    failedAt: job.failedAt?.toISOString() ?? null,
    failureReason: job.failureReason,
    items: job.items.map((item) => ({
      documentId: item.documentId,
      documentName: item.documentName,
      contentType: item.contentType,
      sizeBytes: item.sizeBytes,
      documentPageCount: item.documentPageCount,
      pageRange: item.pageRange,
      pagesSelected: item.pagesSelected,
      /** Whether the file can still be opened or printed again. */
      documentAvailable: Boolean(item.document && !item.document.deletedAt && item.document.expiresAt > now),
    })),
  };
}
