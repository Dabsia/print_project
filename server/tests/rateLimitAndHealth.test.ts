import type { Store } from 'express-rate-limit';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { buildApp } from './helpers.js';

describe('rate limiting', () => {
  it('blocks a client after the limit and tells it when to retry', async () => {
    const { app } = buildApp({ env: { RATE_LIMIT_MAX: '5' } });
    for (let i = 0; i < 5; i++) {
      expect((await request(app).get('/api/v1/anything')).status).toBe(404);
    }
    const blocked = await request(app).get('/api/v1/anything');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(blocked.headers['ratelimit']).toBeDefined();
  });

  it('cannot be dodged by faking X-Forwarded-For', async () => {
    const { app } = buildApp({ env: { RATE_LIMIT_MAX: '3' } });
    for (let i = 0; i < 3; i++) {
      await request(app).get('/api/v1/anything').set('X-Forwarded-For', `203.0.113.${i}`);
    }
    const res = await request(app).get('/api/v1/anything').set('X-Forwarded-For', '198.51.100.7');
    expect(res.status).toBe(429);
  });

  it('uses the real client IP from exactly one trusted proxy', async () => {
    const { app } = buildApp({ env: { RATE_LIMIT_MAX: '2', TRUST_PROXY: '1' } });
    // Behind one proxy, each different client IP gets its own allowance...
    await request(app).get('/api/v1/x').set('X-Forwarded-For', '203.0.113.1');
    await request(app).get('/api/v1/x').set('X-Forwarded-For', '203.0.113.1');
    expect((await request(app).get('/api/v1/x').set('X-Forwarded-For', '203.0.113.1')).status).toBe(429);
    expect((await request(app).get('/api/v1/x').set('X-Forwarded-For', '203.0.113.2')).status).toBe(404);
    // ...and a client can't prepend a fake IP: only the proxy's entry counts.
    const spoofed = await request(app).get('/api/v1/x').set('X-Forwarded-For', '10.9.9.9, 203.0.113.1');
    expect(spoofed.status).toBe(429);
  });

  it('rejects abusive traffic before reading the request body', async () => {
    const { app } = buildApp({ env: { RATE_LIMIT_MAX: '1' } });
    await request(app).get('/api/v1/x');
    const res = await request(app)
      .post('/api/v1/x')
      .set('Content-Type', 'application/json')
      .send('{not json');
    expect(res.status).toBe(429);
  });

  it('does not rate-limit health checks from the load balancer', async () => {
    const { app } = buildApp({ env: { RATE_LIMIT_MAX: '1' } });
    for (let i = 0; i < 5; i++) {
      expect((await request(app).get('/health/live')).status).toBe(200);
    }
  });

  it('keeps serving if the shared store (Redis) is down', async () => {
    const brokenStore: Store = {
      increment: async () => {
        throw new Error('redis down');
      },
      decrement: async () => {},
      resetKey: async () => {},
    };
    const { app } = buildApp({ env: { RATE_LIMIT_MAX: '1' }, deps: { rateLimitStore: brokenStore } });
    expect((await request(app).get('/api/v1/x')).status).toBe(404);
    expect((await request(app).get('/api/v1/x')).status).toBe(404);
  });
});

describe('health checks', () => {
  it('reports ready when the database and Redis respond', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', checks: { database: 'ok', redis: 'ok' } });
  });

  it('reports 503 when a dependency fails, without exposing the error', async () => {
    const { app, logs } = buildApp({
      deps: {
        readinessChecks: {
          database: async () => {
            throw new Error('password authentication failed for user "ysp"');
          },
          redis: async () => {},
        },
      },
    });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'unavailable', checks: { database: 'fail', redis: 'ok' } });
    expect(JSON.stringify(res.body)).not.toContain('password');
    expect(logs.text()).toContain('readiness check failed');
  });

  it('reports 503 when a dependency hangs instead of waiting forever', async () => {
    const { app } = buildApp({
      deps: { readinessChecks: { database: () => new Promise(() => {}), redis: async () => {} } },
    });
    const started = Date.now();
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
