import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { hashToken } from '../src/lib/tokens.js';
import { newPrinterKey } from '../src/modules/printers/printerAuth.js';
import { problemsOf } from '../src/modules/printers/printerStatus.js';
import { MAX_CODE_FAILURES } from '../src/modules/printers/terminalService.js';
import { buildAuthApp, prisma, signUp, uploadPdf } from './authHelpers.js';
import { FRONTEND } from './helpers.js';

type Built = ReturnType<typeof buildAuthApp>;
type App = Built['app'];

async function addPrinter(options: { color?: boolean; duplex?: boolean } = {}) {
  const key = newPrinterKey();
  const printer = await prisma.printer.create({
    data: {
      code: `T-${randomUUID().slice(0, 8).toUpperCase()}`,
      name: 'Test library',
      keyHash: hashToken(key),
      supportsColor: options.color ?? true,
      supportsDuplex: options.duplex ?? true,
      paperSizes: ['A4'],
    },
  });
  return { printer, key };
}

const asPrinter = (app: App, key: string, method: 'get' | 'post', path: string) =>
  request(app)[method](`/api/v1${path}`).set('Authorization', `Printer ${key}`);

const asStudent = (app: App, token: string, method: 'get' | 'post', path: string) =>
  request(app)[method](`/api/v1${path}`).set('Origin', FRONTEND).set('Authorization', `Bearer ${token}`);

async function student(app: App) {
  const s = await signUp(app);
  await prisma.wallet.upsert({
    where: { userId: s.user.id },
    create: { userId: s.user.id, balanceKobo: 1_000_000 },
    update: { balanceKobo: 1_000_000 },
  });
  return { token: s.accessToken, userId: s.user.id as string };
}

/** Uploads, creates and pays for a job. Returns it with its collection code. */
async function paidJob(app: App, token: string, settings: { colorMode?: 'BW' | 'COLOR'; doubleSided?: boolean } = {}) {
  const doc = await uploadPdf(app, token, 2);
  const created = await asStudent(app, token, 'post', '/print-jobs').send({
    items: [{ documentId: doc.id }],
    colorMode: settings.colorMode ?? 'BW',
    paperSize: 'A4',
    copies: 1,
    doubleSided: settings.doubleSided ?? false,
  });
  const paid = await asStudent(app, token, 'post', `/print-jobs/${created.body.job.id}/pay`).send();
  expect(paid.status).toBe(200);
  return paid.body.job as { id: string; collectionCode: string; totalKobo: number };
}

const heartbeat = (app: App, key: string, reasons: string[] = []) =>
  asPrinter(app, key, 'post', '/agent/heartbeat').send({ state: 'idle', reasons });

async function qrToken(app: App, key: string): Promise<string> {
  const res = await asPrinter(app, key, 'get', '/terminal/screen');
  expect(res.status).toBe(200);
  return new URL(res.body.qr.url).hash.slice('#t='.length);
}

async function balance(userId: string) {
  return (await prisma.wallet.findUniqueOrThrow({ where: { userId } })).balanceKobo;
}

describe('printer keys', () => {
  it('refuses the screen and agent without a valid, enabled printer key', async () => {
    const { app } = buildAuthApp();
    const { printer, key } = await addPrinter();

    expect((await request(app).get('/api/v1/terminal/screen')).status).toBe(401);
    expect((await asPrinter(app, newPrinterKey(), 'get', '/terminal/screen')).status).toBe(401);
    expect((await asPrinter(app, key, 'get', '/terminal/screen')).status).toBe(200);

    await prisma.printer.update({ where: { id: printer.id }, data: { enabled: false } });
    expect((await asPrinter(app, key, 'get', '/terminal/screen')).status).toBe(401);
    expect((await asPrinter(app, key, 'post', '/agent/jobs/claim')).status).toBe(401);
  });

  it("won't let a student's access token act as a printer", async () => {
    const { app } = buildAuthApp();
    const { token } = await student(app);
    const res = await request(app).get('/api/v1/terminal/screen').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });
});

describe('signing in at the printer with the QR code', () => {
  it('shows a QR code that opens the app, and the student\'s paid jobs once scanned', async () => {
    const { app } = buildAuthApp();
    const { key } = await addPrinter();
    const { token } = await student(app);
    const job = await paidJob(app, token);

    const idle = await asPrinter(app, key, 'get', '/terminal/screen');
    expect(idle.body.signedIn).toBeNull();
    expect(idle.body.qr.url).toMatch(new RegExp(`^${FRONTEND}/connect#t=`));

    const connect = await asStudent(app, token, 'post', '/printers/connect').send({ token: await qrToken(app, key) });
    expect(connect.status).toBe(200);

    const screen = await asPrinter(app, key, 'get', '/terminal/screen');
    expect(screen.body.qr).toBeNull();
    expect(screen.body.signedIn).toMatchObject({ firstName: 'Chinedu', method: 'QR' });
    expect(screen.body.signedIn.jobs.map((j: { id: string }) => j.id)).toEqual([job.id]);
  });

  it('refuses a used, expired or tampered QR code', async () => {
    const { app } = buildAuthApp();
    const { key } = await addPrinter();
    const first = await student(app);
    const qr = await qrToken(app, key);

    expect((await asStudent(app, first.token, 'post', '/printers/connect').send({ token: qr })).status).toBe(200);
    await asStudent(app, first.token, 'post', '/printers/disconnect').send();
    const reused = await asStudent(app, first.token, 'post', '/printers/connect').send({ token: qr });
    expect(reused.status).toBe(410);
    expect(reused.body.error.code).toBe('QR_EXPIRED');

    const tampered = qr.slice(0, -4) + (qr.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    expect((await asStudent(app, first.token, 'post', '/printers/connect').send({ token: tampered })).status).toBe(410);
  });

  it('lets only one student use a printer at a time', async () => {
    const { app } = buildAuthApp();
    const { key } = await addPrinter();
    const first = await student(app);
    const second = await student(app);
    // Two codes shown a few seconds apart, before anyone scanned.
    const earlier = await qrToken(app, key);
    const later = await qrToken(app, key);

    expect((await asStudent(app, first.token, 'post', '/printers/connect').send({ token: later })).status).toBe(200);
    const res = await asStudent(app, second.token, 'post', '/printers/connect').send({ token: earlier });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PRINTER_BUSY');

    // Once the first student stops using the screen, it frees up.
    await prisma.terminalSession.updateMany({
      where: { userId: first.userId, endedAt: null },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await asPrinter(app, key, 'get', '/terminal/screen')).body.signedIn).toBeNull();
  });

  it("tells the phone which printer it's at, and disconnecting signs out at the printer", async () => {
    const { app } = buildAuthApp();
    const { printer, key } = await addPrinter();
    const { token } = await student(app);

    expect((await asStudent(app, token, 'get', '/printers/session')).body.connected).toBe(false);
    await asStudent(app, token, 'post', '/printers/connect').send({ token: await qrToken(app, key) });
    const status = await asStudent(app, token, 'get', '/printers/session');
    expect(status.body).toMatchObject({ connected: true, printer: { code: printer.code } });

    await asStudent(app, token, 'post', '/printers/disconnect').send();
    expect((await asPrinter(app, key, 'get', '/terminal/screen')).body.signedIn).toBeNull();
  });
});

describe('signing in at the printer with a collection code', () => {
  it('shows just that job', async () => {
    const { app } = buildAuthApp();
    const { key } = await addPrinter();
    const { token } = await student(app);
    const first = await paidJob(app, token);
    await paidJob(app, token);

    const res = await asPrinter(app, key, 'post', '/terminal/sign-in').send({ code: first.collectionCode });
    expect(res.status).toBe(200);
    expect(res.body.signedIn.method).toBe('CODE');
    expect(res.body.signedIn.jobs.map((j: { id: string }) => j.id)).toEqual([first.id]);
  });

  it(`locks the keypad after ${MAX_CODE_FAILURES} wrong codes, even for the right one`, async () => {
    const { app } = buildAuthApp();
    const { key } = await addPrinter();
    const { token } = await student(app);
    const job = await paidJob(app, token);
    const wrong = job.collectionCode === '1234567' ? '7654321' : '1234567';

    for (let i = 1; i < MAX_CODE_FAILURES; i++) {
      const res = await asPrinter(app, key, 'post', '/terminal/sign-in').send({ code: wrong });
      expect(res.status).toBe(404);
      expect(res.body.error.details.attemptsLeft).toBe(MAX_CODE_FAILURES - i);
    }
    const locking = await asPrinter(app, key, 'post', '/terminal/sign-in').send({ code: wrong });
    expect(locking.status).toBe(429);
    expect(locking.body.error.code).toBe('KEYPAD_LOCKED');

    const right = await asPrinter(app, key, 'post', '/terminal/sign-in').send({ code: job.collectionCode });
    expect(right.status).toBe(429);
    expect((await asPrinter(app, key, 'get', '/terminal/screen')).body.keypadLockedUntil).not.toBeNull();
  });

  it("doesn't accept a code for a job that's cancelled or already printing", async () => {
    const { app } = buildAuthApp();
    const { key } = await addPrinter();
    const { token } = await student(app);
    const job = await paidJob(app, token);
    await asStudent(app, token, 'post', `/print-jobs/${job.id}/cancel`).send();

    const res = await asPrinter(app, key, 'post', '/terminal/sign-in').send({ code: job.collectionCode });
    expect(res.status).toBe(404);
  });
});

describe('printing', () => {
  async function signedInAtPrinter(options: { color?: boolean } = {}) {
    const built = buildAuthApp();
    const { printer, key } = await addPrinter(options);
    const s = await student(built.app);
    await heartbeat(built.app, key);
    await asStudent(built.app, s.token, 'post', '/printers/connect').send({ token: await qrToken(built.app, key) });
    return { ...built, printer, key, ...s };
  }

  it('sends the job to the printer, which prints it and reports back', async () => {
    const ctx = await signedInAtPrinter();
    const job = await paidJob(ctx.app, ctx.token);

    const sent = await asPrinter(ctx.app, ctx.key, 'post', '/terminal/print').send({ jobIds: [job.id] });
    expect(sent.status).toBe(200);
    expect(sent.body.signedIn.jobs).toEqual([]);
    expect(sent.body.signedIn.sent).toMatchObject([{ id: job.id, status: 'QUEUED' }]);

    const claimed = await asPrinter(ctx.app, ctx.key, 'post', '/agent/jobs/claim').send();
    expect(claimed.status).toBe(200);
    expect(claimed.body.job).toMatchObject({ id: job.id, colorMode: 'BW', paperSize: 'A4', copies: 1 });
    expect(claimed.body.job.items[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    // Nothing else to print.
    expect((await asPrinter(ctx.app, ctx.key, 'post', '/agent/jobs/claim').send()).status).toBe(204);

    const file = await asPrinter(ctx.app, ctx.key, 'get', `/agent/jobs/${job.id}/items/0/file`).buffer(true);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');

    expect((await asPrinter(ctx.app, ctx.key, 'post', `/agent/jobs/${job.id}/done`).send()).status).toBe(204);
    const view = await asStudent(ctx.app, ctx.token, 'get', `/print-jobs/${job.id}`);
    expect(view.body.job).toMatchObject({ status: 'PRINTED', collectionCode: null, printer: { code: ctx.printer.code } });
    expect(view.body.job.printedAt).not.toBeNull();
  });

  it("won't send jobs while the printer is offline", async () => {
    const ctx = await signedInAtPrinter();
    const job = await paidJob(ctx.app, ctx.token);
    await prisma.printer.update({ where: { id: ctx.printer.id }, data: { lastSeenAt: new Date(Date.now() - 5 * 60_000) } });

    const res = await asPrinter(ctx.app, ctx.key, 'post', '/terminal/print').send({ jobIds: [job.id] });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('PRINTER_OFFLINE');
  });

  it("refuses jobs the printer can't print, and jobs that aren't the student's", async () => {
    const ctx = await signedInAtPrinter({ color: false });
    const colour = await paidJob(ctx.app, ctx.token, { colorMode: 'COLOR' });
    const res = await asPrinter(ctx.app, ctx.key, 'post', '/terminal/print').send({ jobIds: [colour.id] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PRINTER_CANNOT_PRINT');

    const someoneElse = await student(ctx.app);
    const theirs = await paidJob(ctx.app, someoneElse.token);
    const stolen = await asPrinter(ctx.app, ctx.key, 'post', '/terminal/print').send({ jobIds: [theirs.id] });
    expect(stolen.status).toBe(409);
    expect((await prisma.printJob.findUniqueOrThrow({ where: { id: theirs.id } })).printerId).toBeNull();
  });

  it("only gives an agent the jobs sent to its own printer", async () => {
    const ctx = await signedInAtPrinter();
    const job = await paidJob(ctx.app, ctx.token);
    await asPrinter(ctx.app, ctx.key, 'post', '/terminal/print').send({ jobIds: [job.id] });

    const other = await addPrinter();
    expect((await asPrinter(ctx.app, other.key, 'post', '/agent/jobs/claim').send()).status).toBe(204);
    expect((await asPrinter(ctx.app, other.key, 'get', `/agent/jobs/${job.id}/items/0/file`)).status).toBe(404);
  });

  it('refunds a job the printer could not print, once', async () => {
    const ctx = await signedInAtPrinter();
    const job = await paidJob(ctx.app, ctx.token);
    const before = await balance(ctx.userId);
    await asPrinter(ctx.app, ctx.key, 'post', '/terminal/print').send({ jobIds: [job.id] });
    await asPrinter(ctx.app, ctx.key, 'post', '/agent/jobs/claim').send();

    const failed = await asPrinter(ctx.app, ctx.key, 'post', `/agent/jobs/${job.id}/fail`).send({ reason: 'Paper jam' });
    expect(failed.status).toBe(204);
    expect((await asPrinter(ctx.app, ctx.key, 'post', `/agent/jobs/${job.id}/fail`).send({ reason: 'again' })).status).toBe(404);

    expect(await balance(ctx.userId)).toBe(before + job.totalKobo);
    const view = await asStudent(ctx.app, ctx.token, 'get', `/print-jobs/${job.id}`);
    expect(view.body.job).toMatchObject({ status: 'FAILED', failureReason: 'Paper jam' });
  });

  it('fails and refunds jobs that were printing when the agent restarted', async () => {
    const ctx = await signedInAtPrinter();
    const job = await paidJob(ctx.app, ctx.token);
    const before = await balance(ctx.userId);
    await asPrinter(ctx.app, ctx.key, 'post', '/terminal/print').send({ jobIds: [job.id] });
    await asPrinter(ctx.app, ctx.key, 'post', '/agent/jobs/claim').send();

    const res = await asPrinter(ctx.app, ctx.key, 'post', '/agent/recover').send();
    expect(res.body).toEqual({ failed: 1 });
    expect(await balance(ctx.userId)).toBe(before + job.totalKobo);
  });
});

describe('printer status', () => {
  it('turns what the printer reports into plain words, and shows them on the screen', async () => {
    const { app } = buildAuthApp();
    const { key } = await addPrinter();
    await heartbeat(app, key, ['media-jam-error', 'toner-low-report', 'none', '<script>']);

    const screen = await asPrinter(app, key, 'get', '/terminal/screen');
    expect(screen.body.printer).toMatchObject({ online: true, ready: false, problems: ['Paper jam', 'Toner low'] });
  });

  it('ignores reasons it does not know', () => {
    expect(problemsOf(['spool-area-full', 'media-empty-warning'])).toEqual([
      { reason: 'media-empty', message: 'Out of paper', blocking: true },
    ]);
  });
});
