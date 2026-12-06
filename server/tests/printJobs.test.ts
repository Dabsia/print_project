import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildAuthApp, prisma, signUp, uploadPdf } from './authHelpers.js';
import { FRONTEND } from './helpers.js';

type App = ReturnType<typeof buildAuthApp>['app'];

const settings = { colorMode: 'BW', paperSize: 'A4', copies: 1, doubleSided: false };

function post(app: App, token: string, path: string, body?: unknown) {
  const req = request(app)
    .post(`/api/v1/print-jobs${path}`)
    .set('Origin', FRONTEND)
    .set('Authorization', `Bearer ${token}`);
  return body === undefined ? req.send() : req.send(body as object);
}

function get(app: App, token: string, path: string) {
  return request(app).get(`/api/v1/print-jobs${path}`).set('Origin', FRONTEND).set('Authorization', `Bearer ${token}`);
}

async function setUp(env?: Record<string, string>) {
  const built = buildAuthApp(env ? { env } : {});
  const student = await signUp(built.app);
  return { ...built, token: student.accessToken, user: student.user };
}

describe('quotes', () => {
  it('prices a job from the server page counts', async () => {
    const { app, token } = await setUp();
    const notes = await uploadPdf(app, token, 12);
    const slides = await uploadPdf(app, token, 5);

    const res = await post(app, token, '/quote', {
      ...settings,
      copies: 2,
      items: [{ documentId: notes.id, pageRange: '1-3, 7' }, { documentId: slides.id }],
    });

    expect(res.status).toBe(200);
    expect(res.body.quote).toEqual({
      pagesPerCopy: 9,
      totalPages: 18,
      sheets: 18,
      unitPriceKobo: 20_000,
      totalKobo: 360_000,
      currency: 'NGN',
      items: [
        { documentId: notes.id, pageRange: '1-3, 7', pagesSelected: 4 },
        { documentId: slides.id, pageRange: null, pagesSelected: 5 },
      ],
    });
    // A quote creates nothing.
    expect((await get(app, token, '')).body.jobs).toEqual([]);
  });

  it('points at the page range that is wrong', async () => {
    const { app, token } = await setUp();
    const a = await uploadPdf(app, token, 3);
    const b = await uploadPdf(app, token, 4);

    const res = await post(app, token, '/quote', {
      ...settings,
      items: [{ documentId: a.id, pageRange: '1-2' }, { documentId: b.id, pageRange: '2-9' }],
    });

    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual([
      { location: 'body', path: 'items.1.pageRange', message: "This document has 4 pages, so page 9 doesn't exist." },
    ]);
  });

  it('ignores any prices or page counts the browser sends', async () => {
    const { app, token } = await setUp();
    const doc = await uploadPdf(app, token, 3);
    const res = await post(app, token, '/quote', {
      ...settings,
      totalKobo: 1,
      items: [{ documentId: doc.id, pagesSelected: 1 }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('checks settings', async () => {
    const { app, token } = await setUp();
    const doc = await uploadPdf(app, token, 1);
    const items = [{ documentId: doc.id }];
    for (const bad of [
      { ...settings, copies: 0, items },
      { ...settings, copies: 101, items },
      { ...settings, copies: 1.5, items },
      { ...settings, colorMode: 'SEPIA', items },
      { ...settings, paperSize: 'A0', items },
      { ...settings, items: [] },
      { ...settings, items: [...items, ...items] },
    ]) {
      const res = await post(app, token, '/quote', bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("won't price someone else's, deleted or expired documents", async () => {
    const { app, token } = await setUp();
    const other = await signUp(app);
    const theirs = await uploadPdf(app, other.accessToken, 2);
    const expired = await uploadPdf(app, token, 2);
    await prisma.document.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

    for (const documentId of [theirs.id, expired.id, '00000000-0000-7000-8000-000000000000']) {
      const res = await post(app, token, '/quote', { ...settings, items: [{ documentId }] });
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe('DOCUMENT_UNAVAILABLE');
      expect(res.body.error.details[0].path).toBe('items.0.documentId');
    }
  });

  it('publishes the price list', async () => {
    const { app, token } = await setUp();
    const res = await get(app, token, '/pricing');
    expect(res.body).toEqual({
      currency: 'NGN',
      pricePerPageKobo: { BW: { A4: 20_000, LETTER: 20_000, A3: 40_000 }, COLOR: { A4: 30_000, LETTER: 30_000, A3: 60_000 } },
    });
  });
});

describe('creating jobs', () => {
  it('creates a job awaiting payment, with the price locked in', async () => {
    const { app, token, user } = await setUp();
    const doc = await uploadPdf(app, token, 6, 'Thesis Chapter 1.pdf');

    const res = await post(app, token, '', {
      colorMode: 'COLOR',
      paperSize: 'A4',
      copies: 2,
      doubleSided: true,
      items: [{ documentId: doc.id, pageRange: '2-6' }],
    });

    expect(res.status).toBe(201);
    const job = res.body.job;
    expect(job).toMatchObject({
      status: 'AWAITING_PAYMENT',
      colorMode: 'COLOR',
      paperSize: 'A4',
      copies: 2,
      doubleSided: true,
      pagesPerCopy: 5,
      totalPages: 10,
      sheets: 6,
      unitPriceKobo: 30_000,
      totalKobo: 300_000,
      currency: 'NGN',
      cancelledAt: null,
      items: [
        {
          documentId: doc.id,
          documentName: 'Thesis Chapter 1.pdf',
          contentType: 'application/pdf',
          documentPageCount: 6,
          pageRange: '2-6',
          pagesSelected: 5,
          documentAvailable: true,
        },
      ],
    });
    expect(job.reference).toBe(job.id.slice(-8).toUpperCase());
    // Nothing internal leaks out.
    expect(job).not.toHaveProperty('idempotencyKey');
    expect(job).not.toHaveProperty('requestHash');
    expect(job).not.toHaveProperty('userId');

    const row = await prisma.printJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.userId).toBe(user.id);
    // Unpaid jobs expire after a day by default.
    const hours = (row.expiresAt.getTime() - row.createdAt.getTime()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24.01);
  });

  it("never outlives its documents", async () => {
    const { app, token } = await setUp();
    const doc = await uploadPdf(app, token, 1);
    const soon = new Date(Date.now() + 60 * 60_000);
    await prisma.document.update({ where: { id: doc.id }, data: { expiresAt: soon } });

    const res = await post(app, token, '', { ...settings, items: [{ documentId: doc.id }] });
    expect(Date.parse(res.body.job.expiresAt)).toBe(soon.getTime());
  });

  it('returns the same job when a request is repeated with the same key', async () => {
    const { app, token } = await setUp();
    const doc = await uploadPdf(app, token, 2);
    const body = { ...settings, items: [{ documentId: doc.id }] };
    const send = (b: object) => post(app, token, '', b).set('Idempotency-Key', 'checkout-attempt-1');

    const [first, second] = await Promise.all([send(body), send(body)]);
    expect([first.status, second.status].sort()).toEqual([200, 201]);
    expect(first.body.job.id).toBe(second.body.job.id);
    expect(await prisma.printJob.count({ where: { items: { some: { documentId: doc.id } } } })).toBe(1);

    const changed = await send({ ...body, copies: 5 });
    expect(changed.status).toBe(422);
    expect(changed.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const badKey = await post(app, token, '', body).set('Idempotency-Key', 'bad key!');
    expect(badKey.status).toBe(400);
    expect(badKey.body.error.code).toBe('INVALID_IDEMPOTENCY_KEY');
  });

  it('limits how many unpaid jobs one student can have', async () => {
    const { app, token } = await setUp({ MAX_UNPAID_JOBS: '2' });
    const doc = await uploadPdf(app, token, 1);
    const body = { ...settings, items: [{ documentId: doc.id }] };

    expect((await post(app, token, '', body)).status).toBe(201);
    const second = await post(app, token, '', body);
    expect(second.status).toBe(201);
    const third = await post(app, token, '', body);
    expect(third.status).toBe(409);
    expect(third.body.error.code).toBe('TOO_MANY_UNPAID_JOBS');

    // Cancelling one makes room.
    await post(app, token, `/${second.body.job.id}/cancel`);
    expect((await post(app, token, '', body)).status).toBe(201);
  });

  it('needs a signed-in user', async () => {
    const { app } = buildAuthApp();
    const res = await request(app).post('/api/v1/print-jobs').set('Origin', FRONTEND).send({});
    expect(res.status).toBe(401);
  });
});

describe('reading, cancelling and expiring jobs', () => {
  it('lists your own jobs, newest first, a page at a time', async () => {
    const { app, token } = await setUp();
    const other = await signUp(app);
    const doc = await uploadPdf(app, token, 1);
    const theirDoc = await uploadPdf(app, other.accessToken, 1);
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      ids.push((await post(app, token, '', { ...settings, copies: i + 1, items: [{ documentId: doc.id }] })).body.job.id);
    }
    await post(app, other.accessToken, '', { ...settings, items: [{ documentId: theirDoc.id }] });

    const first = await get(app, token, '?limit=2');
    expect(first.body.jobs.map((j: { id: string }) => j.id)).toEqual([ids[2], ids[1]]);
    expect(first.body.nextCursor).toBe(ids[1]);

    const second = await get(app, token, `?limit=2&cursor=${first.body.nextCursor}`);
    expect(second.body.jobs.map((j: { id: string }) => j.id)).toEqual([ids[0]]);
    expect(second.body.nextCursor).toBeNull();

    expect((await get(app, token, '?limit=500')).status).toBe(400);
  });

  it("treats someone else's job as if it doesn't exist", async () => {
    const { app, token } = await setUp();
    const other = await signUp(app);
    const doc = await uploadPdf(app, token, 1);
    const { body } = await post(app, token, '', { ...settings, items: [{ documentId: doc.id }] });

    for (const res of [
      await get(app, other.accessToken, `/${body.job.id}`),
      await post(app, other.accessToken, `/${body.job.id}/cancel`),
      await get(app, token, '/not-a-uuid'),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('JOB_NOT_FOUND');
    }
    expect((await get(app, token, `/${body.job.id}`)).body.job.status).toBe('AWAITING_PAYMENT');
  });

  it('cancels an unpaid job once', async () => {
    const { app, token } = await setUp();
    const doc = await uploadPdf(app, token, 1);
    const { body } = await post(app, token, '', { ...settings, items: [{ documentId: doc.id }] });

    const cancelled = await post(app, token, `/${body.job.id}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.job.status).toBe('CANCELLED');
    expect(cancelled.body.job.cancelledAt).not.toBeNull();

    const again = await post(app, token, `/${body.job.id}/cancel`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('JOB_NOT_CANCELLABLE');
  });

  it("won't cancel a job that has started printing", async () => {
    const { app, token } = await setUp();
    const doc = await uploadPdf(app, token, 1);
    const { body } = await post(app, token, '', { ...settings, items: [{ documentId: doc.id }] });
    await prisma.printJob.update({ where: { id: body.job.id }, data: { status: 'PRINTING' } });

    expect((await post(app, token, `/${body.job.id}/cancel`)).status).toBe(409);
  });

  it('shows unpaid jobs past their deadline as expired, and the timer records it', async () => {
    const { app, token, jobs } = await setUp();
    const doc = await uploadPdf(app, token, 1);
    const { body } = await post(app, token, '', { ...settings, items: [{ documentId: doc.id }] });
    await prisma.printJob.update({ where: { id: body.job.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

    expect((await get(app, token, `/${body.job.id}`)).body.job.status).toBe('EXPIRED');
    expect((await post(app, token, `/${body.job.id}/cancel`)).status).toBe(409);

    expect(await jobs.expireUnpaid()).toBeGreaterThanOrEqual(1);
    expect((await prisma.printJob.findUniqueOrThrow({ where: { id: body.job.id } })).status).toBe('EXPIRED');
  });
});

describe('documents in jobs', () => {
  function deleteDoc(app: App, token: string, id: string) {
    return request(app).delete(`/api/v1/documents/${id}`).set('Origin', FRONTEND).set('Authorization', `Bearer ${token}`);
  }

  it("can't be deleted while an unfinished job needs them", async () => {
    const { app, token } = await setUp();
    const doc = await uploadPdf(app, token, 1);
    const { body } = await post(app, token, '', { ...settings, items: [{ documentId: doc.id }] });

    const blocked = await deleteDoc(app, token, doc.id);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('DOCUMENT_IN_USE');

    await post(app, token, `/${body.job.id}/cancel`);
    expect((await deleteDoc(app, token, doc.id)).status).toBe(204);
  });

  it('keep their history after the file is gone', async () => {
    const { app, token, documents } = await setUp();
    const doc = await uploadPdf(app, token, 4, 'Old Handout.pdf');
    const { body } = await post(app, token, '', { ...settings, items: [{ documentId: doc.id }] });
    await post(app, token, `/${body.job.id}/cancel`);
    await deleteDoc(app, token, doc.id);
    await documents.purgeExpired();

    const job = (await get(app, token, `/${body.job.id}`)).body.job;
    expect(job.items[0]).toMatchObject({
      documentId: null,
      documentName: 'Old Handout.pdf',
      documentPageCount: 4,
      documentAvailable: false,
    });
  });

  it('are kept while a paid job waits at the printer, even past their expiry', async () => {
    const { app, token, documents, files } = await setUp();
    const doc = await uploadPdf(app, token, 1);
    const { body } = await post(app, token, '', { ...settings, items: [{ documentId: doc.id }] });
    await prisma.printJob.update({ where: { id: body.job.id }, data: { status: 'QUEUED' } });
    const row = await prisma.document.update({ where: { id: doc.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

    await documents.purgeExpired();

    expect(await prisma.document.count({ where: { id: doc.id } })).toBe(1);
    expect(files.has(row.storageKey)).toBe(true);
  });
});
