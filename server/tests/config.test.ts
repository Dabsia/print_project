import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config/env.js';
import { baseEnv } from './helpers.js';

// Fake keys are assembled at runtime so secret scanners don't mistake them for real ones.
const fakeKey = (mode: 'live' | 'test', body: string) => ['sk', mode, body].join('_');

const prodEnv = {
  ...baseEnv,
  NODE_ENV: 'production',
  LOG_LEVEL: 'info',
  CORS_ORIGINS: 'https://yoursmartprint.ng',
  APP_URL: 'https://yoursmartprint.ng',
  MAIL_DRIVER: 'smtp',
  SMTP_URL: 'smtps://user:smtp-secret-pw@smtp.example.com:465',
  STORAGE_DRIVER: 's3',
  S3_BUCKET: 'yoursmartprint-documents',
  S3_ENDPOINT: 'https://0123456789abcdef.r2.cloudflarestorage.com',
  S3_ACCESS_KEY_ID: 'r2-access-key-id',
  S3_SECRET_ACCESS_KEY: 's3-secret-key-value',
  PAYSTACK_SECRET_KEY: fakeKey('live', 'notarealkey'),
};

function problemsFor(env: Record<string, string | undefined>): string {
  try {
    loadConfig(env);
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return (err as Error).message;
  }
  throw new Error('expected loadConfig to throw');
}

describe('configuration', () => {
  it('loads a valid environment with safe defaults', () => {
    const config = loadConfig(baseEnv);
    expect(config.PORT).toBe(4000);
    expect(config.TRUST_PROXY).toBe(0);
    expect(config.CORS_ORIGINS).toEqual(['http://localhost:5173']);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it('refuses to start without a database or Redis URL', () => {
    const message = problemsFor({ ...baseEnv, DATABASE_URL: undefined, REDIS_URL: undefined });
    expect(message).toContain('DATABASE_URL');
    expect(message).toContain('REDIS_URL');
  });

  it('never echoes secret values in its error messages', () => {
    const message = problemsFor({
      ...baseEnv,
      DATABASE_URL: 'mysql://root:super-secret-db-pw@db/app',
      REDIS_URL: 'http://:super-secret-redis-pw@cache',
    });
    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('super-secret');
  });

  it.each([
    ['a wildcard', '*'],
    ['a path', 'https://yoursmartprint.ng/app'],
    ['a trailing slash', 'https://yoursmartprint.ng/'],
    ['no scheme', 'yoursmartprint.ng'],
  ])('rejects a CORS origin with %s', (_label, origin) => {
    expect(problemsFor({ ...baseEnv, CORS_ORIGINS: origin })).toContain('CORS_ORIGINS');
  });

  it('accepts a valid production config', () => {
    expect(loadConfig(prodEnv).NODE_ENV).toBe('production');
  });

  it.each(['http://yoursmartprint.ng', 'https://localhost:5173'])(
    'rejects %s as a production origin',
    (origin) => {
      expect(problemsFor({ ...prodEnv, CORS_ORIGINS: origin })).toContain('CORS_ORIGINS');
    },
  );

  it('rejects debug logging in production', () => {
    expect(problemsFor({ ...prodEnv, LOG_LEVEL: 'debug' })).toContain('LOG_LEVEL');
  });

  it('caps how many proxies can be trusted', () => {
    expect(problemsFor({ ...baseEnv, TRUST_PROXY: '99' })).toContain('TRUST_PROXY');
  });

  describe('auth settings', () => {
    it('refuses to start without a JWT secret, or with a short one', () => {
      expect(problemsFor({ ...baseEnv, JWT_SECRET: undefined })).toContain('JWT_SECRET');
      expect(problemsFor({ ...baseEnv, JWT_SECRET: 'short-secret' })).toContain('JWT_SECRET');
    });

    it('never echoes the JWT secret in its error message', () => {
      expect(problemsFor({ ...baseEnv, JWT_SECRET: 'leaky-secret' })).not.toContain('leaky-secret');
    });

    it('refuses the example JWT secret from .env.example in production', () => {
      const message = problemsFor({ ...prodEnv, JWT_SECRET: 'dev-only-jwt-secret-change-me-0123456789abcdef' });
      expect(message).toContain('JWT_SECRET');
      expect(message).not.toContain('dev-only-jwt-secret');
    });

    it('requires an https APP_URL in production, since it goes into reset emails', () => {
      expect(problemsFor({ ...prodEnv, APP_URL: 'http://yoursmartprint.ng' })).toContain('APP_URL');
    });

    it('refuses the log mail driver in production', () => {
      expect(problemsFor({ ...prodEnv, MAIL_DRIVER: 'log' })).toContain('MAIL_DRIVER');
    });

    it('needs an SMTP_URL for the smtp driver, and never echoes it', () => {
      expect(problemsFor({ ...prodEnv, SMTP_URL: undefined })).toContain('SMTP_URL');
      expect(problemsFor({ ...prodEnv, SMTP_URL: 'http://u:smtp-secret-pw@x' })).not.toContain('smtp-secret-pw');
    });

    it('allows SameSite=None cookies only in production, where they are Secure', () => {
      expect(problemsFor({ ...baseEnv, COOKIE_SAMESITE: 'none' })).toContain('COOKIE_SAMESITE');
      expect(loadConfig({ ...prodEnv, COOKIE_SAMESITE: 'none' }).COOKIE_SAMESITE).toBe('none');
    });
  });

  describe('document storage', () => {
    it('keeps files in a local folder by default, with a 10 MB, 7-day limit', () => {
      const config = loadConfig(baseEnv);
      expect(config.STORAGE_DRIVER).toBe('local');
      expect(config.UPLOAD_MAX_MB).toBe(10);
      expect(config.DOCUMENT_RETENTION_DAYS).toBe(7);
      expect(config.S3_FORCE_PATH_STYLE).toBe(false);
    });

    it('needs a bucket and keys for the s3 driver, and never echoes the secret', () => {
      const message = problemsFor({ ...baseEnv, STORAGE_DRIVER: 's3', S3_SECRET_ACCESS_KEY: 's3-secret-key-value' });
      expect(message).toContain('S3_BUCKET');
      expect(message).toContain('S3_ACCESS_KEY_ID');
      expect(message).not.toContain('s3-secret-key-value');
    });

    it('refuses local storage and plain-http endpoints in production', () => {
      expect(problemsFor({ ...prodEnv, STORAGE_DRIVER: 'local' })).toContain('STORAGE_DRIVER');
      expect(problemsFor({ ...prodEnv, S3_ENDPOINT: 'http://storage.example.com' })).toContain('S3_ENDPOINT');
    });

    it('caps the upload size', () => {
      expect(problemsFor({ ...baseEnv, UPLOAD_MAX_MB: '500' })).toContain('UPLOAD_MAX_MB');
    });
  });

  describe('payments', () => {
    it('allows running without Paystack in development (top-ups switched off)', () => {
      const config = loadConfig(baseEnv);
      expect(config.PAYSTACK_SECRET_KEY).toBeUndefined();
      expect(config.WALLET_MIN_TOPUP_NAIRA).toBe(100);
      expect(config.WALLET_MAX_TOPUP_NAIRA).toBe(50_000);
    });

    it('needs a live Paystack key in production, and never echoes it', () => {
      expect(problemsFor({ ...prodEnv, PAYSTACK_SECRET_KEY: undefined })).toContain('PAYSTACK_SECRET_KEY');
      const message = problemsFor({ ...prodEnv, PAYSTACK_SECRET_KEY: fakeKey('test', 'secretvalue123') });
      expect(message).toContain('must be a live key');
      expect(message).not.toContain('secretvalue123');
    });

    it('refuses things that are not Paystack secret keys', () => {
      expect(problemsFor({ ...baseEnv, PAYSTACK_SECRET_KEY: 'pk_test_abc' })).toContain('PAYSTACK_SECRET_KEY');
    });

    it('checks the top-up limits make sense', () => {
      expect(problemsFor({ ...baseEnv, WALLET_MIN_TOPUP_NAIRA: '5000', WALLET_MAX_TOPUP_NAIRA: '1000' })).toContain(
        'WALLET_MIN_TOPUP_NAIRA',
      );
    });
  });
});
