import { pipeline } from 'node:stream/promises';
import express, { Router, type RequestHandler } from 'express';
import { AppError } from '../../lib/errors.js';
import type { PrismaClient } from '../../lib/prisma.js';
import type { AccessTokens } from '../../lib/tokens.js';
import { createRateLimiter, type RateLimitStoreFactory } from '../../middleware/rateLimit.js';
import { authOf, requireAuth } from '../../middleware/requireAuth.js';
import { toDocumentView, type DocumentService } from './documentService.js';
import { contentDisposition } from './inspect.js';

/** The browser sends the file name in this header, URL-encoded. */
export const FILE_NAME_HEADER = 'x-file-name';

export interface DocumentsRouterDeps {
  prisma: PrismaClient;
  tokens: AccessTokens;
  documents: DocumentService;
  maxUploadBytes: number;
  rateLimitStore?: RateLimitStoreFactory;
}

function tooLarge(maxBytes: number): AppError {
  return new AppError(413, 'FILE_TOO_LARGE', `Files can be up to ${Math.round(maxBytes / (1024 * 1024))} MB.`);
}

/**
 * Upload is the raw file as the request body (not a multipart form), with its
 * name in the X-File-Name header. That keeps parsing simple: one size limit,
 * no form parser, and nothing is read until the user is signed in.
 */
export function documentsRouter(deps: DocumentsRouterDeps): Router {
  const { documents, maxUploadBytes } = deps;
  const router = Router();
  router.use(requireAuth(deps.tokens, deps.prisma));

  const uploadLimiter = createRateLimiter({
    windowMs: 60 * 60_000,
    limit: 60,
    failOpen: true,
    keyGenerator: (_req, res) => `user:${authOf(res).userId}`,
    message: 'You have uploaded a lot of files in the last hour. Please wait a little and try again.',
    ...(deps.rateLimitStore ? { store: deps.rateLimitStore('rl:upload:') } : {}),
  });

  // Refuse an oversized file from its declared length, before reading any of it.
  const checkLength: RequestHandler = (req, _res, next) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxUploadBytes) {
      next(tooLarge(maxUploadBytes));
      return;
    }
    next();
  };

  const readFile = express.raw({
    type: () => true,
    limit: maxUploadBytes,
    // Compressed uploads are refused, so a small request can't expand into a huge file.
    inflate: false,
  });

  router.post('/', uploadLimiter, checkLength, readFile, async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new AppError(400, 'NO_FILE', 'Choose a file to upload.');
    }
    const name = req.headers[FILE_NAME_HEADER];
    const doc = await documents.upload(authOf(res).userId, typeof name === 'string' ? name : undefined, req.body);
    res.status(201).json({ document: toDocumentView(doc) });
  });

  router.get('/', async (_req, res) => {
    const docs = await documents.list(authOf(res).userId);
    res.json({ documents: docs.map(toDocumentView) });
  });

  router.get('/:id', async (req, res) => {
    const doc = await documents.get(authOf(res).userId, req.params.id);
    res.json({ document: toDocumentView(doc) });
  });

  router.get('/:id/file', async (req, res) => {
    const { doc, file } = await documents.open(authOf(res).userId, req.params.id);
    res.setHeader('Content-Type', doc.contentType);
    res.setHeader('Content-Length', String(doc.sizeBytes));
    res.setHeader('Content-Disposition', contentDisposition(doc.name));
    try {
      await pipeline(file, res);
    } catch (err) {
      // Usually the student closed the tab mid-download; nothing to send back.
      req.log.warn({ err, documentId: doc.id }, 'document download did not finish');
    }
  });

  router.delete('/:id', async (req, res) => {
    await documents.remove(authOf(res).userId, req.params.id);
    res.status(204).end();
  });

  return router;
}


