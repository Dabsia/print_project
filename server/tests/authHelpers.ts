import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { PDFDocument } from 'pdf-lib';
import type { Store } from 'express-rate-limit';
import request from 'supertest';
import { afterAll, inject } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { createLogger } from '../src/lib/logger.js';
import { FileNotFoundError, type FileStore } from '../src/lib/fileStore.js';
import type { Mail, Mailer } from '../src/lib/mailer.js';
import type { PaystackClient } from '../src/lib/paystack.js';
import { createPrisma } from '../src/lib/prisma.js';
import { buildFeatures } from '../src/routes/index.js';
import { baseEnv, captureLogs, FRONTEND } from './helpers.js';

export const prisma = createPrisma(inject('testDatabaseUrl'));
afterAll(() => prisma.$disconnect());

export const STRONG_PASSWORD = 'Printing2Day';

export function uniqueEmail(): string {
  return `student-${randomUUID().slice(0, 8)}@uni.edu.ng`;
}

/** Keeps sent emails in memory so tests can read reset links. */
export function captureMailer() {
  const sent: Mail[] = [];
  const mailer: Mailer = {
    async send(mail) {
      sent.push(mail);
    },
  };
  return { mailer, sent };
}

/** Keeps uploaded files in memory, so tests can see exactly what was stored. */
export function memoryFileStore() {
  const files = new Map<string, { body: Buffer; contentType: string }>();
  const store: FileStore = {
    async put(key, body, contentType) {
      files.set(key, { body: Buffer.from(body), contentType });
    },
    async get(key) {
      const file = files.get(key);
      if (!file) throw new FileNotFoundError(key);
      return Readable.from([file.body]);
    },
    async delete(key) {
      files.delete(key);
    },
    async check() {},
  };
  return { store, files };
}

export function buildAuthApp(
  options: {
    env?: Record<string, string>;
    rateLimitStore?: (prefix: string) => Store;
    store?: FileStore;
    paystack?: PaystackClient | null;
  } = {},
) {
  const config = loadConfig({ ...baseEnv, ...options.env });
  const logs = captureLogs();
  const logger = createLogger({ level: 'info', nodeEnv: 'test' }, logs.stream);
  const { mailer, sent } = captureMailer();
  const memory = memoryFileStore();
  const store = options.store ?? memory.store;
  const { routes, auth, tokens, documents, jobs, wallet } = buildFeatures({
    config,
    logger,
    prisma,
    mailer,
    store,
    paystack: options.paystack ?? null,
    ...(options.rateLimitStore ? { rateLimitStore: options.rateLimitStore } : {}),
  });
  const app = createApp({
    config,
    logger,
    readinessChecks: { database: async () => {}, redis: async () => {} },
    routes,
  });
  return { app, logs, sent, auth, tokens, config, documents, jobs, wallet, files: memory.files };
}

type App = ReturnType<typeof buildAuthApp>['app'];

export function signupBody(overrides: Record<string, unknown> = {}) {
  return {
    fullName: 'Chinedu Okafor',
    email: uniqueEmail(),
    phone: '+234 812 345 6789',
    password: STRONG_PASSWORD,
    acceptTerms: true,
    ...overrides,
  };
}

/** Signs up through the API with a cookie-keeping agent, like a browser would. */
export async function signUp(app: App, overrides: Record<string, unknown> = {}) {
  const agent = request.agent(app);
  const body = signupBody(overrides);
  const res = await agent.post('/api/v1/auth/signup').set('Origin', FRONTEND).send(body);
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    agent,
    email: body.email as string,
    password: body.password as string,
    accessToken: res.body.accessToken as string,
    user: res.body.user,
    res,
  };
}

/** Pulls the Set-Cookie line for the refresh cookie out of a response. */
export function refreshCookieOf(res: request.Response): string | undefined {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  return raw?.find((line) => line.startsWith('ysp_refresh='));
}

export function cookieValue(setCookie: string): string {
  return setCookie.split(';')[0]!.slice('ysp_refresh='.length);
}

/** Waits for the background reset email and returns the token from its link. */
export async function waitForResetToken(sent: Mail[], to: string): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const mail = sent.find((m) => m.to === to);
    const match = mail?.text.match(/#token=([A-Za-z0-9_-]{43})/);
    if (match) return match[1]!;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`no reset email arrived for ${to}`);
}

/** A blank PDF with the given number of pages. */
export async function pdfWithPages(pages: number): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pages; i++) pdf.addPage();
  return Buffer.from(await pdf.save());
}

/** Uploads a blank PDF and returns the document the API sent back. */
export async function uploadPdf(app: App, token: string, pages: number, name = `notes-${pages}p.pdf`) {
  const res = await request(app)
    .post('/api/v1/documents')
    .set('Origin', FRONTEND)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/pdf')
    .set('X-File-Name', encodeURIComponent(name))
    .send(await pdfWithPages(pages));
  if (res.status !== 201) throw new Error(`upload failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.document as { id: string; name: string; pageCount: number };
}
