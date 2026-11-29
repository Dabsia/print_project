import { z } from 'zod';

/**
 * Every setting the server reads from the environment is declared and checked
 * here. If anything is missing or unsafe, the server refuses to start instead
 * of running half-configured.
 */

const origin = z.string().refine(
  (value) => {
    try {
      const url = new URL(value);
      return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
    } catch {
      return false;
    }
  },
  { message: 'must be an origin like https://example.com (no path, trailing slash or wildcard)' },
);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// Secrets that appear in this repository. Production must never use them.
const KNOWN_DEV_SECRETS = new Set(['dev-only-jwt-secret-change-me-0123456789abcdef']);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    HOST: z.string().min(1).default('0.0.0.0'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, error: 'must be a postgresql:// URL' }),
    REDIS_URL: z.url({ protocol: /^rediss?$/, error: 'must be a redis:// or rediss:// URL' }),

    CORS_ORIGINS: z
      .string()
      .transform((value) =>
        value
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean),
      )
      .pipe(z.array(origin).min(1, 'must list at least one origin')),

    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),

    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60_000),
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),

    // --- Auth (Phase 2) ---
    /** Signs access tokens. Generate with: openssl rand -base64 48 */
    JWT_SECRET: z.string().min(32, 'must be at least 32 characters (use: openssl rand -base64 48)'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    /** SameSite for the refresh cookie. Keep "lax" by serving the API from the same site as the frontend. */
    COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),
    /** The frontend's address, used to build password reset links. */
    APP_URL: origin,

    // --- Email ---
    MAIL_DRIVER: z.enum(['log', 'smtp']).default('log'),
    SMTP_URL: z.url({ protocol: /^smtps?$/, error: 'must be an smtp:// or smtps:// URL' }).optional(),
    MAIL_FROM: z.string().min(3).default('YourSmartPrint <no-reply@yoursmartprint.ng>'),

    // --- Documents (Phase 3) ---
    /** "local" keeps files in a folder (development only); "s3" works with AWS S3 and Cloudflare R2. */
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    STORAGE_LOCAL_DIR: z.string().min(1).default('./storage'),
    S3_BUCKET: z.string().min(3).optional(),
    /** "auto" for Cloudflare R2; the bucket's region (e.g. eu-west-1) for AWS. */
    S3_REGION: z.string().min(1).default('auto'),
    /** Needed for R2 (https://<account id>.r2.cloudflarestorage.com); leave unset for AWS. */
    S3_ENDPOINT: z.url({ protocol: /^https?$/, error: 'must be an https:// URL' }).optional(),
    S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    S3_FORCE_PATH_STYLE: z.stringbool().default(false),
    UPLOAD_MAX_MB: z.coerce.number().int().min(1).max(50).default(10),
    /** Uploaded files are deleted automatically after this many days. */
    DOCUMENT_RETENTION_DAYS: z.coerce.number().int().min(1).max(30).default(7),
    MAX_DOCUMENTS_PER_USER: z.coerce.number().int().min(1).max(500).default(50),

    // --- Print jobs (Phase 4) ---
    /** An unpaid print job expires after this many hours. */
    UNPAID_JOB_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
    MAX_UNPAID_JOBS: z.coerce.number().int().min(1).max(100).default(20),

    // --- Wallet and payments (Phase 5) ---
    /** From the Paystack dashboard: Settings -> API Keys & Webhooks. Server only; never sent to the browser. */
    PAYSTACK_SECRET_KEY: z
      .string()
      .regex(/^sk_(test|live)_[A-Za-z0-9]+$/, 'must be a Paystack secret key (sk_test_... or sk_live_...)')
      .optional(),
    PAYSTACK_BASE_URL: z.url({ protocol: /^https?$/ }).default('https://api.paystack.co'),
    WALLET_MIN_TOPUP_NAIRA: z.coerce.number().int().min(50).default(100),
    WALLET_MAX_TOPUP_NAIRA: z.coerce.number().int().max(1_000_000).default(50_000),
    /** Keeps the amount held for any one student small. */
    WALLET_MAX_BALANCE_NAIRA: z.coerce.number().int().max(5_000_000).default(100_000),
  })
  .superRefine((env, ctx) => {
    if (env.MAIL_DRIVER === 'smtp' && !env.SMTP_URL) {
      ctx.addIssue({ code: 'custom', path: ['SMTP_URL'], message: 'is required when MAIL_DRIVER is smtp' });
    }

    if (env.COOKIE_SAMESITE === 'none' && env.NODE_ENV !== 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SAMESITE'],
        message: 'can be none only in production, where cookies are sent over https',
      });
    }

    if (env.WALLET_MIN_TOPUP_NAIRA > env.WALLET_MAX_TOPUP_NAIRA) {
      ctx.addIssue({ code: 'custom', path: ['WALLET_MIN_TOPUP_NAIRA'], message: 'must not be more than WALLET_MAX_TOPUP_NAIRA' });
    }
    if (env.WALLET_MAX_TOPUP_NAIRA > env.WALLET_MAX_BALANCE_NAIRA) {
      ctx.addIssue({ code: 'custom', path: ['WALLET_MAX_TOPUP_NAIRA'], message: 'must not be more than WALLET_MAX_BALANCE_NAIRA' });
    }

    if (env.STORAGE_DRIVER === 's3') {
      for (const key of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) {
        if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'is required when STORAGE_DRIVER is s3' });
      }
    }

    if (env.NODE_ENV !== 'production') return;

    if (!env.PAYSTACK_SECRET_KEY?.startsWith('sk_live_')) {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYSTACK_SECRET_KEY'],
        message: 'must be a live key (sk_live_...) in production',
      });
    }
    if (new URL(env.PAYSTACK_BASE_URL).protocol !== 'https:') {
      ctx.addIssue({ code: 'custom', path: ['PAYSTACK_BASE_URL'], message: 'must use https in production' });
    }

    if (env.STORAGE_DRIVER === 'local') {
      ctx.addIssue({
        code: 'custom',
        path: ['STORAGE_DRIVER'],
        message: 'must be s3 in production (a local folder is lost on redeploy and not shared between servers)',
      });
    }
    if (env.S3_ENDPOINT && new URL(env.S3_ENDPOINT).protocol !== 'https:') {
      ctx.addIssue({ code: 'custom', path: ['S3_ENDPOINT'], message: 'must use https in production' });
    }

    if (KNOWN_DEV_SECRETS.has(env.JWT_SECRET)) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_SECRET'],
        message: 'is the example value from .env.example; generate a new one for production',
      });
    }

    const appUrl = new URL(env.APP_URL);
    if (appUrl.protocol !== 'https:' || LOCAL_HOSTS.has(appUrl.hostname)) {
      ctx.addIssue({ code: 'custom', path: ['APP_URL'], message: 'must be an https origin that is not localhost in production' });
    }

    if (env.MAIL_DRIVER === 'log') {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_DRIVER'],
        message: 'must be smtp in production (the log driver writes reset links to the log)',
      });
    }

    env.CORS_ORIGINS.forEach((value, index) => {
      const url = new URL(value);
      if (url.protocol !== 'https:' || LOCAL_HOSTS.has(url.hostname)) {
        ctx.addIssue({
          code: 'custom',
          path: ['CORS_ORIGINS', index],
          message: 'must be an https origin that is not localhost in production',
        });
      }
    });

    if (env.LOG_LEVEL === 'debug' || env.LOG_LEVEL === 'trace') {
      ctx.addIssue({
        code: 'custom',
        path: ['LOG_LEVEL'],
        message: 'debug and trace logging are not allowed in production',
      });
    }
  });

export type Config = Readonly<z.infer<typeof schema>>;

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/**
 * Parses the environment. Error messages name the setting and the rule it
 * broke but never echo the value, so secrets don't end up in logs.
 */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const key = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `  - ${key}: ${issue.message}`;
    });
    throw new ConfigError(`Invalid server configuration:\n${problems.join('\n')}`);
  }
  return Object.freeze(result.data);
}
