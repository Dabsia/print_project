import { Router } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError } from '../src/lib/errors.js';
import { validate } from '../src/middleware/validate.js';
import { buildApp, FRONTEND } from './helpers.js';

function testRouter() {
  const router = Router();
  router.get('/boom', () => {
    throw new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2');
  });
  router.get('/async-boom', async () => {
    throw new Error('internal detail');
  });
  router.get('/forbidden', () => {
    throw new AppError(403, 'FORBIDDEN', 'You cannot do that');
  });
  router.post(
    '/echo',
    validate({ body: z.strictObject({ name: z.string().min(1).max(50), copies: z.number().int().min(1).max(100) }) }),
    (_req, res) => {
      res.json({ received: res.locals.validated?.body });
    },
  );
  router.post('/login', (req, res) => {
    req.log.info({ body: req.body }, 'login attempt');
    res.json({ ok: true });
  });
  return router;
}

const { app, logs } = buildApp({ deps: { routes: [{ path: '/test', router: testRouter() }] } });

describe('security headers', () => {
  it('sets strict headers on every response and hides the framework', async () => {
    const res = await request(app).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['strict-transport-security']).toContain('max-age=31536000');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('sets the same headers on error responses', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('CORS and cross-site requests', () => {
  it('lets the frontend read responses, with credentials', async () => {
    const res = await request(app).get('/health/live').set('Origin', FRONTEND);
    expect(res.headers['access-control-allow-origin']).toBe(FRONTEND);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('answers the frontend preflight', async () => {
    const res = await request(app)
      .options('/api/v1/test/echo')
      .set('Origin', FRONTEND)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,authorization');
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(FRONTEND);
  });

  it('gives other sites no CORS access', async () => {
    const res = await request(app).get('/health/live').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('does not treat a lookalike origin as trusted', async () => {
    const res = await request(app).get('/health/live').set('Origin', `${FRONTEND}.evil.example`);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it.each(['https://evil.example', 'null'])('blocks a POST sent from %s', async (origin) => {
    const res = await request(app).post('/api/v1/test/login').set('Origin', origin).send({ email: 'a@b.c' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('allows POSTs from the frontend and from clients with no Origin', async () => {
    const fromFrontend = await request(app).post('/api/v1/test/login').set('Origin', FRONTEND).send({});
    const fromAgent = await request(app).post('/api/v1/test/login').send({});
    expect(fromFrontend.status).toBe(200);
    expect(fromAgent.status).toBe(200);
  });
});

describe('error responses', () => {
  it('returns a JSON 404 for unknown routes', async () => {
    const res = await request(app).get('/api/v1/unknown');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it.each(['/api/v1/test/boom', '/api/v1/test/async-boom'])(
    'hides internal details of unexpected errors (%s) but logs them',
    async (path) => {
      const res = await request(app).get(path);
      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('INTERNAL_ERROR');
      const raw = JSON.stringify(res.body);
      expect(raw).not.toMatch(/ECONNREFUSED|hunter2|internal detail|stack|at .*\.ts/);
      expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
      expect(logs.text()).toContain('unhandled error');
    },
  );

  it('passes on messages from deliberate errors', async () => {
    const res = await request(app).get('/api/v1/test/forbidden');
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: 'FORBIDDEN', message: 'You cannot do that' });
  });

  it('rejects malformed JSON without leaking parser internals', async () => {
    const res = await request(app)
      .post('/api/v1/test/echo')
      .set('Content-Type', 'application/json')
      .send('{"name": "x", ');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
    expect(JSON.stringify(res.body)).not.toMatch(/SyntaxError|position|Unexpected/);
  });

  it('rejects request bodies over 100kb', async () => {
    const res = await request(app)
      .post('/api/v1/test/echo')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ name: 'x'.repeat(110 * 1024), copies: 1 }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('input validation', () => {
  it('passes valid input through', async () => {
    const res = await request(app).post('/api/v1/test/echo').send({ name: 'CV.pdf', copies: 2 });
    expect(res.status).toBe(200);
    expect(res.body.received).toEqual({ name: 'CV.pdf', copies: 2 });
  });

  it('rejects wrong types and says which field is wrong', async () => {
    const res = await request(app).post('/api/v1/test/echo').send({ name: 'CV.pdf', copies: '2' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.details).toEqual([expect.objectContaining({ location: 'body', path: 'copies' })]);
  });

  it('rejects unexpected fields such as a client-supplied price', async () => {
    const res = await request(app).post('/api/v1/test/echo').send({ name: 'CV.pdf', copies: 2, price: 0 });
    expect(res.status).toBe(400);
  });

  it('rejects prototype-pollution payloads', async () => {
    const res = await request(app)
      .post('/api/v1/test/echo')
      .set('Content-Type', 'application/json')
      .send('{"name":"x","copies":1,"__proto__":{"isAdmin":true}}');
    expect(res.status).toBe(400);
    expect(({} as Record<string, unknown>).isAdmin).toBeUndefined();
  });
});

describe('request IDs', () => {
  it('generates one when the client sends none', async () => {
    const res = await request(app).get('/health/live');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps a well-formed ID from the client', async () => {
    const res = await request(app).get('/health/live').set('X-Request-Id', 'agent-08.job_42');
    expect(res.headers['x-request-id']).toBe('agent-08.job_42');
  });

  it.each(['x'.repeat(65), 'abc def', '../../etc', '<script>'])('replaces an unsafe ID (%s)', async (bad) => {
    const res = await request(app).get('/health/live').set('X-Request-Id', bad);
    expect(res.headers['x-request-id']).not.toBe(bad);
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('logging', () => {
  it('never writes passwords, tokens, cookies or query strings to the logs', async () => {
    await request(app)
      .post('/api/v1/test/login?resetToken=query-secret-123')
      .set('Authorization', 'Bearer header-secret-123')
      .set('Cookie', 'refresh=cookie-secret-123')
      .send({ email: 'ada@example.com', password: 'body-secret-123', nested: { token: 'nested-secret-123' } });
    const text = logs.text();
    expect(text).toContain('login attempt');
    expect(text).toContain('[REDACTED]');
    expect(text).not.toMatch(/(query|header|cookie|body|nested)-secret-123/);
  });
});
