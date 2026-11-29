import { createHash, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { Document, Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../lib/errors.js';
import { FileNotFoundError, type FileStore } from '../../lib/fileStore.js';
import type { Logger } from '../../lib/logger.js';
import type { PrismaClient } from '../../lib/prisma.js';
import { cleanFileName, countPages, detectType } from './inspect.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DocumentServiceDeps {
  prisma: PrismaClient;
  store: FileStore;
  logger: Logger;
  retentionDays: number;
  maxPerUser: number;
}

/** Documents a student can see and use: not deleted and not expired. */
export function visibleDocuments(userId: string, now = new Date()) {
  return { userId, deletedAt: null, expiresAt: { gt: now } } satisfies Prisma.DocumentWhereInput;
}

/** Print jobs that haven't finished still need their documents. */
export function unfinishedJobs(now = new Date()): Prisma.PrintJobWhereInput {
  return {
    OR: [{ status: 'AWAITING_PAYMENT', expiresAt: { gt: now } }, { status: { in: ['QUEUED', 'PRINTING'] } }],
  };
}

function notFound(): AppError {
  return new AppError(404, 'DOCUMENT_NOT_FOUND', 'This document no longer exists. It may have been deleted or expired.');
}

/**
 * Uploading, listing, downloading and deleting a student's documents. Every
 * lookup is scoped to the signed-in user, and someone else's document gets
 * the same 404 as one that doesn't exist, so IDs reveal nothing.
 */
export class DocumentService {
  constructor(private readonly deps: DocumentServiceDeps) {}

  private visible(userId: string) {
    return visibleDocuments(userId);
  }

  async upload(userId: string, rawName: string | undefined, bytes: Buffer): Promise<Document> {
    const { prisma, store } = this.deps;

    const active = await prisma.document.count({ where: this.visible(userId) });
    if (active >= this.deps.maxPerUser) {
      throw new AppError(
        409,
        'TOO_MANY_DOCUMENTS',
        `You can keep up to ${this.deps.maxPerUser} documents at a time. Delete some, then try again.`,
      );
    }

    const type = detectType(bytes);
    if (!type) {
      throw new AppError(415, 'UNSUPPORTED_FILE_TYPE', "This file isn't a PDF, JPG or PNG. Save Word documents as PDF first, then upload them.");
    }
    const pageCount = await countPages(bytes, type);

    // The key never includes the file name, which is personal and untrusted.
    const storageKey = `documents/${userId}/${randomUUID()}`;
    await store.put(storageKey, bytes, type);

    try {
      return await prisma.document.create({
        data: {
          userId,
          name: cleanFileName(rawName, type),
          contentType: type,
          sizeBytes: bytes.length,
          pageCount,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          storageKey,
          expiresAt: new Date(Date.now() + this.deps.retentionDays * DAY_MS),
        },
      });
    } catch (err) {
      // Don't leave a file in storage that no row points to.
      await store.delete(storageKey).catch((deleteErr: unknown) => {
        this.deps.logger.error({ err: deleteErr, storageKey }, 'could not remove file after failed upload');
      });
      throw err;
    }
  }

  list(userId: string): Promise<Document[]> {
    return this.deps.prisma.document.findMany({ where: this.visible(userId), orderBy: { createdAt: 'desc' } });
  }

  async get(userId: string, id: string): Promise<Document> {
    if (!UUID.test(id)) throw notFound();
    const doc = await this.deps.prisma.document.findFirst({ where: { id, ...this.visible(userId) } });
    if (!doc) throw notFound();
    return doc;
  }

  async open(userId: string, id: string): Promise<{ doc: Document; file: Readable }> {
    const doc = await this.get(userId, id);
    try {
      return { doc, file: await this.deps.store.get(doc.storageKey) };
    } catch (err) {
      if (err instanceof FileNotFoundError) {
        this.deps.logger.error({ documentId: doc.id }, 'document row exists but its file is missing from storage');
        throw notFound();
      }
      throw err;
    }
  }

  /**
   * Hides the document straight away, then removes the file. If removing the
   * file fails, the cleanup job tries again later, so a delete is never lost.
   */
  async remove(userId: string, id: string): Promise<void> {
    if (!UUID.test(id)) throw notFound();
    const inUse = await this.deps.prisma.printJobItem.count({
      where: { documentId: id, document: { userId }, job: unfinishedJobs() },
    });
    if (inUse > 0) {
      throw new AppError(
        409,
        'DOCUMENT_IN_USE',
        "This document is in a print job that hasn't finished. Cancel that job first, or wait until it's printed.",
      );
    }
    const { count } = await this.deps.prisma.document.updateMany({
      where: { id, ...this.visible(userId) },
      data: { deletedAt: new Date() },
    });
    if (count === 0) throw notFound();
    void this.purge({ id }).catch((err: unknown) => {
      this.deps.logger.warn({ err, documentId: id }, 'could not remove deleted document yet; cleanup will retry');
    });
  }

  /**
   * Removes the stored files and rows of deleted and expired documents.
   * Runs on a timer. Safe to run on several servers at once: deleting
   * something already gone is not an error.
   */
  async purgeExpired(batchSize = 100): Promise<number> {
    let removed = 0;
    for (;;) {
      const batch = await this.deps.prisma.document.findMany({
        where: {
          OR: [{ deletedAt: { not: null } }, { expiresAt: { lte: new Date() } }],
          // A paid job waiting at the printer still needs its file.
          NOT: { printJobItems: { some: { job: { status: { in: ['QUEUED', 'PRINTING'] } } } } },
        },
        select: { id: true, storageKey: true },
        take: batchSize,
      });
      if (batch.length === 0) return removed;

      let progressed = false;
      for (const doc of batch) {
        try {
          await this.deps.store.delete(doc.storageKey);
          await this.deps.prisma.document.deleteMany({ where: { id: doc.id } });
          removed++;
          progressed = true;
        } catch (err) {
          this.deps.logger.error({ err, documentId: doc.id }, 'could not remove expired document');
        }
      }
      // Storage is failing; stop and let the next run retry.
      if (!progressed || batch.length < batchSize) return removed;
    }
  }

  private async purge(where: { id: string }): Promise<void> {
    const doc = await this.deps.prisma.document.findFirst({
      where: { ...where, deletedAt: { not: null } },
      select: { id: true, storageKey: true },
    });
    if (!doc) return;
    await this.deps.store.delete(doc.storageKey);
    await this.deps.prisma.document.deleteMany({ where: { id: doc.id } });
  }
}

/** The only shape a document is sent to the client in. */
export function toDocumentView(doc: Document) {
  return {
    id: doc.id,
    name: doc.name,
    contentType: doc.contentType,
    sizeBytes: doc.sizeBytes,
    pageCount: doc.pageCount,
    createdAt: doc.createdAt.toISOString(),
    expiresAt: doc.expiresAt.toISOString(),
  };
}
