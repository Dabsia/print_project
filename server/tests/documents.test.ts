import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { FileStore } from '../src/lib/fileStore.js';
import { buildAuthApp, memoryFileStore, prisma, signUp } from './authHelpers.js';
import { FRONTEND } from './helpers.js';

async function pdfWithPages(pages: number): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pages; i++) pdf.addPage();
  return Buffer.from(await pdf.save());
}

/** "Encrypted" only to restrict copying: opens without a password and its pages can be read. */
async function restrictedPdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  pdf.addPage();
  pdf.context.trailerInfo.Encrypt = pdf.context.register(pdf.context.obj({ Filter: 'Standard' }));
  return Buffer.from(await pdf.save());
}

/** Needs a password to open, so its contents (and page count) can't be read. */
const LOCKED_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Length 5 >>\nstream\n\x8f\x02\x91\x13\x07\nendstream\nendobj\ntrailer\n<< /Encrypt 1 0 R >>\n%%EOF\n', 'latin1');

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 2)]);

type App = ReturnType<typeof buildAuthApp>['app'];

function upload(app: App, token: string, body: Buffer, name?: string, contentType = 'application/pdf') {
  const req = request(app)
    .post('/api/v1/documents')
    .set('Origin', FRONTEND)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', contentType);
  if (name !== undefined) req.set('X-File-Name', encodeURIComponent(name));
  return req.send(body);
}

function authed(app: App, token: string, method: 'get' | 'delete', path: string) {
  return request(app)[method](`/api/v1/documents${path}`).set('Origin', FRONTEND).set('Authorization', `Bearer ${token}`);
}

describe('uploading documents', () => {
  it('stores a PDF and counts its pages on the server', async () => {
    const { app, files } = buildAuthApp();
    const { accessToken, user } = await signUp(app);
    const bytes = await pdfWithPages(3);

    const res = await upload(app, accessToken, bytes, 'Lecture Notes – Week 3.pdf');

    expect(res.status).toBe(201);
    expect(res.body.document).toMatchObject({
      name: 'Lecture Notes – Week 3.pdf',
      contentType: 'application/pdf',
      sizeBytes: bytes.length,
      pageCount: 3,
    });
    expect(Object.keys(res.body.document).sort()).toEqual(
      ['contentType', 'createdAt', 'expiresAt', 'id', 'name', 'pageCount', 'sizeBytes'].sort(),
    );

    const row = await prisma.document.findUniqueOrThrow({ where: { id: res.body.document.id } });
    expect(row.userId).toBe(user.id);
    expect(row.storageKey).toMatch(new RegExp(`^documents/${user.id}/[0-9a-f-]{36}$`));
    // The file name never ends up in the storage key.
    expect(row.storageKey).not.toContain('Lecture');
    expect(files.get(row.storageKey)?.body.equals(bytes)).toBe(true);
    expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('keeps documents for the retention period', async () => {
    const { app } = buildAuthApp({ env: { DOCUMENT_RETENTION_DAYS: '3' } });
    const { accessToken } = await signUp(app);
    const res = await upload(app, accessToken, await pdfWithPages(1), 'a.pdf');
    const lifetime = Date.parse(res.body.document.expiresAt) - Date.parse(res.body.document.createdAt);
    expect(lifetime).toBeGreaterThan(3 * 86_400_000 - 5000);
    expect(lifetime).toBeLessThan(3 * 86_400_000 + 5000);
  });

  it('accepts JPG and PNG images as one page each', async () => {
    const { app } = buildAuthApp();
    const { accessToken } = await signUp(app);

    const jpg = await upload(app, accessToken, JPEG, 'passport.jpg', 'image/jpeg');
    const png = await upload(app, accessToken, PNG, 'chart.png', 'image/png');

    expect(jpg.status).toBe(201);
    expect(jpg.body.document).toMatchObject({ contentType: 'image/jpeg', pageCount: 1 });
    expect(png.status).toBe(201);
    expect(png.body.document).toMatchObject({ contentType: 'image/png', pageCount: 1 });
  });

  it('judges the type by the file contents, not what the browser claims', async () => {
    const { app } = buildAuthApp();
    const { accessToken } = await signUp(app);

    // A PDF sent as an image is still a PDF.
    const disguisedPdf = await upload(app, accessToken, await pdfWithPages(2), 'scan.jpg', 'image/jpeg');
    expect(disguisedPdf.status).toBe(201);
    expect(disguisedPdf.body.document).toMatchObject({ contentType: 'application/pdf', pageCount: 2 });

    // An HTML page sent as a PDF is refused.
    const html = await upload(app, accessToken, Buffer.from('<html><script>alert(1)</script></html>'), 'cv.pdf');
    expect(html.status).toBe(415);
    expect(html.body.error.code).toBe('UNSUPPORTED_FILE_TYPE');
  });

  it('refuses damaged PDFs and ones that need a password', async () => {
    const { app, files } = buildAuthApp();
    const { accessToken } = await signUp(app);
    const before = files.size;

    const damaged = await upload(app, accessToken, Buffer.from('%PDF-1.7\nthis is not really a pdf'), 'broken.pdf');
    expect(damaged.status).toBe(422);
    expect(damaged.body.error.code).toBe('UNREADABLE_DOCUMENT');

    const locked = await upload(app, accessToken, LOCKED_PDF, 'locked.pdf');
    expect(locked.status).toBe(422);
    expect(locked.body.error.code).toBe('PROTECTED_DOCUMENT');

    expect(files.size).toBe(before);
  });

  it('accepts PDFs that are restricted but open without a password', async () => {
    const { app } = buildAuthApp();
    const { accessToken } = await signUp(app);
    const res = await upload(app, accessToken, await restrictedPdf(), 'journal-article.pdf');
    expect(res.status).toBe(201);
    expect(res.body.document.pageCount).toBe(2);
  });

  it('refuses files over the size limit before reading them', async () => {
    const { app } = buildAuthApp({ env: { UPLOAD_MAX_MB: '1' } });
    const { accessToken } = await signUp(app);

    const res = await upload(app, accessToken, Buffer.alloc(1024 * 1024 + 1, 0x25));

    expect(res.status).toBe(413);
    expect(res.body.error).toMatchObject({ code: 'FILE_TOO_LARGE', message: 'Files can be up to 1 MB.' });
  });

  it('refuses an empty upload', async () => {
    const { app } = buildAuthApp();
    const { accessToken } = await signUp(app);
    const res = await upload(app, accessToken, Buffer.alloc(0));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('NO_FILE');
  });

  it('refuses compressed uploads', async () => {
    const { app } = buildAuthApp();
    const { accessToken } = await signUp(app);
    const res = await upload(app, accessToken, await pdfWithPages(1)).set('Content-Encoding', 'gzip');
    expect(res.status).toBe(415);
  });

  it('cleans up unsafe file names', async () => {
    const { app } = buildAuthApp();
    const { accessToken } = await signUp(app);
    const bytes = await pdfWithPages(1);

    const tricky = await upload(app, accessToken, bytes, '../../etc/invoice‮fdp.exe\u0007');
    expect(tricky.body.document.name).toBe('.._.._etc_invoicefdp.exe');

    const missing = await upload(app, accessToken, bytes);
    expect(missing.body.document.name).toBe('document.pdf');

    const long = await upload(app, accessToken, bytes, `${'a'.repeat(300)}.pdf`);
    expect(long.body.document.name).toHaveLength(200);
    expect(long.body.document.name.endsWith('.pdf')).toBe(true);
  });

  it('limits how many documents one student keeps', async () => {
    const { app } = buildAuthApp({ env: { MAX_DOCUMENTS_PER_USER: '2' } });
    const { accessToken } = await signUp(app);
    const bytes = await pdfWithPages(1);

    expect((await upload(app, accessToken, bytes, '1.pdf')).status).toBe(201);
    expect((await upload(app, accessToken, bytes, '2.pdf')).status).toBe(201);
    const third = await upload(app, accessToken, bytes, '3.pdf');
    expect(third.status).toBe(409);
    expect(third.body.error.code).toBe('TOO_MANY_DOCUMENTS');
  });

  it('needs a signed-in user, and reads nothing before checking', async () => {
    const { app, files } = buildAuthApp();
    const res = await request(app)
      .post('/api/v1/documents')
      .set('Origin', FRONTEND)
      .set('Content-Type', 'application/pdf')
      .send(await pdfWithPages(1));
    expect(res.status).toBe(401);
    expect(files.size).toBe(0);
  });

  it('removes the stored file if saving the record fails', async () => {
    const memory = memoryFileStore();
    let userId = '';
    // Deleting the user between storing the file and saving its record makes the save fail.
    const failing: FileStore = {
      ...memory.store,
      async put(key, body, type) {
        await memory.store.put(key, body, type);
        await prisma.user.delete({ where: { id: userId } });
      },
    };
    const { app } = buildAuthApp({ store: failing });
    const { accessToken, user } = await signUp(app);
    userId = user.id;

    const res = await upload(app, accessToken, await pdfWithPages(1), 'x.pdf');

    expect(res.status).toBe(500);
    expect(memory.files.size).toBe(0);
  });
});

describe('reading and deleting documents', () => {
  it('lists only your own documents, newest first', async () => {
    const { app } = buildAuthApp();
    const me = await signUp(app);
    const someoneElse = await signUp(app);
    const bytes = await pdfWithPages(1);

    const first = await upload(app, me.accessToken, bytes, 'first.pdf');
    const second = await upload(app, me.accessToken, bytes, 'second.pdf');
    await upload(app, someoneElse.accessToken, bytes, 'not-mine.pdf');

    const res = await authed(app, me.accessToken, 'get', '');
    expect(res.status).toBe(200);
    expect(res.body.documents.map((d: { id: string }) => d.id)).toEqual([second.body.document.id, first.body.document.id]);
  });

  it('downloads the exact file with safe headers', async () => {
    const { app } = buildAuthApp();
    const { accessToken } = await signUp(app);
    const bytes = await pdfWithPages(2);
    const { body } = await upload(app, accessToken, bytes, 'Résumé "final".pdf');

    const res = await authed(app, accessToken, 'get', `/${body.document.id}/file`)
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });

    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body as Buffer, bytes)).toBe(0);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-length']).toBe(String(bytes.length));
    expect(res.headers['content-disposition']).toBe(
      `attachment; filename="R_sum_ _final_.pdf"; filename*=UTF-8''R%C3%A9sum%C3%A9%20_final_.pdf`,
    );
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it("treats someone else's document as if it doesn't exist", async () => {
    const { app } = buildAuthApp();
    const owner = await signUp(app);
    const other = await signUp(app);
    const { body } = await upload(app, owner.accessToken, await pdfWithPages(1), 'private.pdf');
    const id = body.document.id;

    for (const [method, path] of [
      ['get', `/${id}`],
      ['get', `/${id}/file`],
      ['delete', `/${id}`],
    ] as const) {
      const res = await authed(app, other.accessToken, method, path);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('DOCUMENT_NOT_FOUND');
    }
    // Still there for its owner.
    expect((await authed(app, owner.accessToken, 'get', `/${id}`)).status).toBe(200);
  });

  it('returns 404 for IDs that are not UUIDs', async () => {
    const { app } = buildAuthApp();
    const { accessToken } = await signUp(app);
    const res = await authed(app, accessToken, 'get', '/not-a-uuid');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('DOCUMENT_NOT_FOUND');
  });

  it('deletes a document and its stored file', async () => {
    const { app, files } = buildAuthApp();
    const { accessToken } = await signUp(app);
    const { body } = await upload(app, accessToken, await pdfWithPages(1), 'gone.pdf');
    const { storageKey } = await prisma.document.findUniqueOrThrow({ where: { id: body.document.id } });

    const res = await authed(app, accessToken, 'delete', `/${body.document.id}`);
    expect(res.status).toBe(204);
    expect((await authed(app, accessToken, 'get', `/${body.document.id}`)).status).toBe(404);
    expect((await authed(app, accessToken, 'delete', `/${body.document.id}`)).status).toBe(404);

    await expect.poll(() => files.has(storageKey)).toBe(false);
    await expect.poll(() => prisma.document.count({ where: { id: body.document.id } })).toBe(0);
  });

  it('hides expired documents and the cleanup job removes them', async () => {
    const { app, files, documents } = buildAuthApp();
    const { accessToken } = await signUp(app);
    const keep = await upload(app, accessToken, await pdfWithPages(1), 'keep.pdf');
    const old = await upload(app, accessToken, await pdfWithPages(1), 'old.pdf');
    const oldRow = await prisma.document.update({
      where: { id: old.body.document.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const list = await authed(app, accessToken, 'get', '');
    expect(list.body.documents.map((d: { id: string }) => d.id)).toEqual([keep.body.document.id]);
    expect((await authed(app, accessToken, 'get', `/${old.body.document.id}/file`)).status).toBe(404);

    expect(await documents.purgeExpired()).toBeGreaterThanOrEqual(1);
    expect(files.has(oldRow.storageKey)).toBe(false);
    expect(await prisma.document.count({ where: { id: oldRow.id } })).toBe(0);
    expect(await prisma.document.count({ where: { id: keep.body.document.id } })).toBe(1);
  });

  it('keeps retrying cleanup when storage fails', async () => {
    const memory = memoryFileStore();
    let storageDown = true;
    const flaky: FileStore = {
      ...memory.store,
      async delete(key) {
        if (storageDown) throw new Error('storage unavailable');
        await memory.store.delete(key);
      },
    };
    const { app, documents } = buildAuthApp({ store: flaky });
    const { accessToken } = await signUp(app);
    const { body } = await upload(app, accessToken, await pdfWithPages(1), 'retry.pdf');

    expect((await authed(app, accessToken, 'delete', `/${body.document.id}`)).status).toBe(204);
    // Hidden at once even though the file couldn't be removed yet.
    expect((await authed(app, accessToken, 'get', `/${body.document.id}`)).status).toBe(404);
    expect(await prisma.document.count({ where: { id: body.document.id } })).toBe(1);

    storageDown = false;
    await documents.purgeExpired();
    expect(await prisma.document.count({ where: { id: body.document.id } })).toBe(0);
    expect(memory.files.size).toBe(0);
  });
});
