import type { Readable } from 'node:stream';
import type { Prisma, Printer } from '../../generated/prisma/client.js';
import { AppError } from '../../lib/errors.js';
import type { FileStore } from '../../lib/fileStore.js';
import type { Logger } from '../../lib/logger.js';
import type { PrismaClient } from '../../lib/prisma.js';
import { creditWallet } from '../wallet/ledger.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** IPP state reasons are short keywords; anything else is dropped. */
const REASON = /^[a-z0-9-]{1,64}$/;

export const PRINTER_STATES = ['idle', 'processing', 'stopped'] as const;
export type PrinterState = (typeof PRINTER_STATES)[number];

const jobForAgent = {
  items: {
    orderBy: { position: 'asc' },
    include: { document: { select: { sha256: true, storageKey: true } } },
  },
} satisfies Prisma.PrintJobInclude;
type JobForAgent = Prisma.PrintJobGetPayload<{ include: typeof jobForAgent }>;

export interface AgentServiceDeps {
  prisma: PrismaClient;
  store: FileStore;
  logger: Logger;
}

function jobNotFound(): AppError {
  return new AppError(404, 'JOB_NOT_FOUND', 'This job is not printing on this printer.');
}

/**
 * The agent: a small program on the computer beside each printer. It checks
 * in every few seconds, takes jobs that students sent to its printer from the
 * screen, downloads the files, prints them, and reports back. It only ever
 * sees jobs sent to its own printer.
 */
export class AgentService {
  constructor(private readonly deps: AgentServiceDeps) {}

  /** The agent is alive, and this is what the printer says about itself. */
  async heartbeat(printer: Printer, report: { state: PrinterState; reasons: readonly string[] }): Promise<void> {
    const reasons = [...new Set(report.reasons.map((r) => r.trim().toLowerCase()))]
      .filter((r) => REASON.test(r) && r !== 'none')
      .slice(0, 20);
    await this.deps.prisma.printer.update({
      where: { id: printer.id },
      data: { lastSeenAt: new Date(), state: report.state, stateReasons: reasons },
    });
  }

  /**
   * Takes the oldest job sent to this printer and marks it as printing. Two
   * agents asking at once can't both get the same job.
   */
  async claim(printer: Printer): Promise<JobForAgent | null> {
    const { prisma } = this.deps;
    for (let attempt = 0; attempt < 5; attempt++) {
      const next = await prisma.printJob.findFirst({
        where: { printerId: printer.id, status: 'QUEUED', releasedAt: { not: null } },
        orderBy: { releasedAt: 'asc' },
        select: { id: true },
      });
      if (!next) return null;
      const { count } = await prisma.printJob.updateMany({
        where: { id: next.id, printerId: printer.id, status: 'QUEUED' },
        data: { status: 'PRINTING', printStartedAt: new Date() },
      });
      if (count === 1) return prisma.printJob.findUniqueOrThrow({ where: { id: next.id }, include: jobForAgent });
    }
    return null;
  }

  private async printingJob(printer: Printer, jobId: string): Promise<JobForAgent> {
    if (!UUID.test(jobId)) throw jobNotFound();
    const job = await this.deps.prisma.printJob.findFirst({
      where: { id: jobId, printerId: printer.id, status: 'PRINTING' },
      include: jobForAgent,
    });
    if (!job) throw jobNotFound();
    return job;
  }

  /** One document of a job this printer is printing. */
  async openFile(printer: Printer, jobId: string, position: number): Promise<{ file: Readable; sizeBytes: number; contentType: string }> {
    const job = await this.printingJob(printer, jobId);
    const item = job.items.find((i) => i.position === position);
    if (!item) throw jobNotFound();
    if (!item.document) {
      throw new AppError(410, 'FILE_GONE', 'This document is no longer stored, so it cannot be printed.');
    }
    return {
      file: await this.deps.store.get(item.document.storageKey),
      sizeBytes: item.sizeBytes,
      contentType: item.contentType,
    };
  }

  /** Every page came out. The collection code stops working. */
  async done(printer: Printer, jobId: string): Promise<void> {
    await this.printingJob(printer, jobId);
    const { count } = await this.deps.prisma.printJob.updateMany({
      where: { id: jobId, printerId: printer.id, status: 'PRINTING' },
      data: { status: 'PRINTED', printedAt: new Date(), collectionCode: null },
    });
    if (count === 0) throw jobNotFound();
  }

  /**
   * The job couldn't be printed. The student gets their money back straight
   * away (once: the ledger allows one refund per job).
   */
  async fail(printer: Printer, jobId: string, reason: string): Promise<void> {
    const job = await this.printingJob(printer, jobId);
    await this.failJobs(printer, [job], reason);
  }

  /**
   * The agent restarted. Anything it was printing may or may not have come
   * out, so those jobs are failed and refunded rather than printed twice.
   */
  async recover(printer: Printer): Promise<number> {
    const jobs = await this.deps.prisma.printJob.findMany({
      where: { printerId: printer.id, status: 'PRINTING' },
      select: { id: true, userId: true, totalKobo: true, paidAt: true },
    });
    await this.failJobs(printer, jobs, 'The printer restarted before your job finished.');
    return jobs.length;
  }

  private async failJobs(
    printer: Printer,
    jobs: readonly { id: string; userId: string; totalKobo: number; paidAt: Date | null }[],
    reason: string,
  ): Promise<void> {
    const failureReason = reason.trim().slice(0, 200) || 'The printer could not print this job.';
    for (const job of jobs) {
      await this.deps.prisma.$transaction(async (tx) => {
        const { count } = await tx.printJob.updateMany({
          where: { id: job.id, printerId: printer.id, status: 'PRINTING' },
          data: { status: 'FAILED', failedAt: new Date(), failureReason, collectionCode: null },
        });
        if (count === 0) return;
        if (job.paidAt) {
          await creditWallet(tx, {
            userId: job.userId,
            amountKobo: job.totalKobo,
            type: 'REFUND',
            description: `Refund: print job #${job.id.slice(-8).toUpperCase()} could not be printed`,
            jobId: job.id,
          });
        }
      });
      this.deps.logger.warn({ printer: printer.code, jobId: job.id, reason: failureReason }, 'print job failed and was refunded');
    }
  }
}

/** The only shape a job is sent to an agent in. */
export function toAgentJob(job: JobForAgent) {
  return {
    id: job.id,
    reference: job.id.slice(-8).toUpperCase(),
    colorMode: job.colorMode,
    paperSize: job.paperSize,
    copies: job.copies,
    doubleSided: job.doubleSided,
    totalPages: job.totalPages,
    items: job.items.map((item) => ({
      position: item.position,
      contentType: item.contentType,
      sizeBytes: item.sizeBytes,
      /** Null means every page. */
      pageRange: item.pageRange,
      /** So the agent can check it downloaded exactly the right file. */
      sha256: item.document?.sha256 ?? null,
    })),
  };
}
