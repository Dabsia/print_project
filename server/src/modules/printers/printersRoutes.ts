import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '../../lib/prisma.js';
import type { AccessTokens } from '../../lib/tokens.js';
import { createRateLimiter, type RateLimitStoreFactory } from '../../middleware/rateLimit.js';
import { authOf, requireAuth } from '../../middleware/requireAuth.js';
import { validate } from '../../middleware/validate.js';
import { PRINTER_STATES, toAgentJob, type AgentService } from './agentService.js';
import { printerOf, requirePrinter } from './printerAuth.js';
import type { TerminalService } from './terminalService.js';

// The schema is only passed so TypeScript knows the shape of the body it checked.
const body = <T extends z.ZodType>(_schema: T) => (res: { locals: { validated?: { body?: unknown } } }) =>
  res.locals.validated?.body as z.infer<T>;

const connectBody = z.strictObject({ token: z.string().min(20).max(2000) });
const codeBody = z.strictObject({ code: z.string().max(20) });
const printBody = z.strictObject({ jobIds: z.array(z.uuid()).min(1).max(20) });
const heartbeatBody = z.strictObject({
  state: z.enum(PRINTER_STATES),
  reasons: z.array(z.string().max(100)).max(50).default([]),
});
const failBody = z.strictObject({ reason: z.string().max(500) });
const positionParam = z.coerce.number().int().min(0).max(100);

/** For students in the app: the printer list, and connecting their phone to a printer's screen. */
export function printersRouter(deps: { prisma: PrismaClient; tokens: AccessTokens; terminals: TerminalService }): Router {
  const { terminals } = deps;
  const router = Router();
  router.use(requireAuth(deps.tokens, deps.prisma));

  router.get('/', async (_req, res) => {
    res.json({ printers: await terminals.listPrinters() });
  });

  /** The phone scanned the QR code on a printer's screen. */
  router.post('/connect', validate({ body: connectBody }), async (_req, res) => {
    res.json(await terminals.connectWithQr(authOf(res).userId, body(connectBody)(res).token));
  });

  router.post('/disconnect', async (_req, res) => {
    await terminals.disconnect(authOf(res).userId);
    res.status(204).end();
  });

  router.get('/session', async (_req, res) => {
    res.json(await terminals.phoneStatus(authOf(res).userId));
  });

  return router;
}

/** For the printer's touchscreen. Signs in with the printer's key, never as a student. */
export function terminalRouter(deps: {
  prisma: PrismaClient;
  terminals: TerminalService;
  rateLimitStore?: RateLimitStoreFactory;
}): Router {
  const { terminals } = deps;
  const router = Router();
  router.use(requirePrinter(deps.prisma));

  // The keypad already locks after a few wrong codes; this also caps how fast anyone can try.
  const codeLimiter = createRateLimiter({
    windowMs: 60_000,
    limit: 20,
    failOpen: false,
    keyGenerator: (_req, res) => `printer:${printerOf(res).id}`,
    message: 'Too many tries. Wait a minute and try again.',
    ...(deps.rateLimitStore ? { store: deps.rateLimitStore('rl:terminal-code:') } : {}),
  });

  router.get('/screen', async (_req, res) => {
    res.json(await terminals.screen(printerOf(res)));
  });

  router.post('/sign-in', codeLimiter, validate({ body: codeBody }), async (_req, res) => {
    const printer = printerOf(res);
    await terminals.signInWithCode(printer, body(codeBody)(res).code.replace(/\s/g, ''));
    res.json(await terminals.screen(printer));
  });

  router.post('/touch', async (_req, res) => {
    await terminals.touch(printerOf(res));
    res.status(204).end();
  });

  router.post('/print', validate({ body: printBody }), async (_req, res) => {
    const printer = printerOf(res);
    await terminals.print(printer, body(printBody)(res).jobIds);
    res.json(await terminals.screen(printer));
  });

  router.post('/sign-out', async (_req, res) => {
    await terminals.signOut(printerOf(res));
    res.status(204).end();
  });

  return router;
}

/** For the agent beside the printer. Signs in with the same printer key as the screen. */
export function agentRouter(deps: { prisma: PrismaClient; agent: AgentService }): Router {
  const { agent } = deps;
  const router = Router();
  router.use(requirePrinter(deps.prisma));

  router.post('/heartbeat', validate({ body: heartbeatBody }), async (_req, res) => {
    await agent.heartbeat(printerOf(res), body(heartbeatBody)(res));
    res.status(204).end();
  });

  /** Run once when the agent starts. */
  router.post('/recover', async (_req, res) => {
    res.json({ failed: await agent.recover(printerOf(res)) });
  });

  /** The next job to print, or 204 if there's nothing to do. */
  router.post('/jobs/claim', async (_req, res) => {
    const job = await agent.claim(printerOf(res));
    if (!job) {
      res.status(204).end();
      return;
    }
    res.json({ job: toAgentJob(job) });
  });

  router.get('/jobs/:id/items/:position/file', async (req, res) => {
    const position = positionParam.safeParse(req.params.position);
    const { file, sizeBytes, contentType } = await agent.openFile(
      printerOf(res),
      req.params.id,
      position.success ? position.data : -1,
    );
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', String(sizeBytes));
    try {
      await pipeline(file, res);
    } catch (err) {
      req.log.warn({ err, jobId: req.params.id }, 'agent download did not finish');
    }
  });

  router.post('/jobs/:id/done', async (req, res) => {
    await agent.done(printerOf(res), req.params.id);
    res.status(204).end();
  });

  router.post('/jobs/:id/fail', validate({ body: failBody }), async (req, res) => {
    await agent.fail(printerOf(res), String(req.params.id), body(failBody)(res).reason);
    res.status(204).end();
  });

  return router;
}
