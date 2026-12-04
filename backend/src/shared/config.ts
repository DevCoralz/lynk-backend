import { z } from 'zod';

// Load .env if present (Node built-in, no dotenv dependency).
try {
  process.loadEnvFile();
} catch {
  // no .env file in this environment - rely on real env vars
}

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('0.0.0.0'),

  // Owner/superuser connection: migrations + credential lookups
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  // Restricted role used for every user-scoped query (RLS enforced)
  APP_DATABASE_URL: z.string().min(1, 'APP_DATABASE_URL is required'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_ISSUER: z.string().default('lynk'),
  JWT_AUDIENCE: z.string().default('lynk-api'),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),

  CORS_ORIGINS: z.string().default('*'),
  PUBLIC_APP_URL: z.string().url().default('http://localhost:3000'),

  // Telegram (MTProto) storage for media uploads. Optional: when unset, media
  // endpoints return 503 and the rest of the app keeps working.
  TELEGRAM_API_ID: z.coerce.number().int().positive().optional(),
  TELEGRAM_API_HASH: z.string().min(1).optional(),
  TELEGRAM_SESSION: z.string().min(1).optional(),
  TELEGRAM_CHANNEL: z.string().min(1).optional(),
  // Some secret stores call it TELEGRAM_CHANNEL_ID.
  TELEGRAM_CHANNEL_ID: z.string().min(1).optional(),
  MEDIA_MAX_BYTES: z.coerce.number().int().positive().default(26_214_400),

  BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),

  // In-process background workers (scheduled messages, bot webhook retries).
  // Turn off for processes that should only serve HTTP.
  WORKERS_ENABLED: z
    .string()
    .optional()
    .transform((value) => value !== 'false'),
  SCHEDULED_MESSAGES_INTERVAL_MS: z.coerce.number().int().min(1000).default(30_000),
  WEBHOOK_RETRY_INTERVAL_MS: z.coerce.number().int().min(1000).default(15_000),

  // Wallets (optional). WALLET_ENCRYPTION_KEY enables custodial wallets; when it is
  // set, CHAIN_WEBHOOK_SECRET must also be set so the chain webhook endpoint is
  // not left open (see modules/wallets/service.ts).
  WALLET_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-f]{64}$/i)
    .optional(),
  CHAIN_WEBHOOK_SECRET: z.string().min(1).optional(),

  EMAIL_FROM: z.string().default('Lynk <no-reply@lynk.app>'),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_SECURE: z
    .string()
    .optional()
    .transform((value) => value === 'true'),
});

const parsed = schema.safeParse(process.env);

// Cross-field validation: wallets enabled implies a chain webhook secret.
if (parsed.success) {
  const d = parsed.data;
  if (
    d.WALLET_ENCRYPTION_KEY &&
    !d.CHAIN_WEBHOOK_SECRET &&
    !process.env.WEBHOOK_SECRET &&
    !process.env.WALLET_WEBHOOK_SECRET &&
    !process.env.CHAIN_WEBHOOK_SIGNING_SECRET &&
    !process.env.WEBHOOK_SIGNING_SECRET
  ) {
    console.error(
      'Invalid environment configuration:\n  - CHAIN_WEBHOOK_SECRET: required when WALLET_ENCRYPTION_KEY is set (wallets enabled)',
    );
    process.exit(1);
  }
}

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
    .join('\n');
  // Fail fast: never start an auth server with a broken config.
  console.error(`Invalid environment configuration:\n${issues}`);
  process.exit(1);
}

const env = parsed.data;

export const config = {
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  port: env.PORT,
  host: env.HOST,

  databaseUrl: env.DATABASE_URL,
  appDatabaseUrl: env.APP_DATABASE_URL,

  jwt: {
    secret: env.JWT_SECRET,
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    accessTtl: env.ACCESS_TOKEN_TTL,
    refreshTtlDays: env.REFRESH_TOKEN_TTL_DAYS,
  },

  // CORS is an explicit allowlist. A wildcard is never reflected: it expands to
  // the local development origins only, so production must list real origins.
  corsOrigins:
    env.CORS_ORIGINS.trim() === '*'
      ? [env.PUBLIC_APP_URL.replace(/\/$/, ''), 'http://localhost:3000', 'http://127.0.0.1:3000']
      : env.CORS_ORIGINS.split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),

  publicAppUrl: env.PUBLIC_APP_URL.replace(/\/$/, ''),
  bcryptRounds: env.BCRYPT_ROUNDS,

  workers: {
    enabled: env.WORKERS_ENABLED,
    scheduledMessagesIntervalMs: env.SCHEDULED_MESSAGES_INTERVAL_MS,
    webhookRetryIntervalMs: env.WEBHOOK_RETRY_INTERVAL_MS,
  },

  mail: {
    from: env.EMAIL_FROM,
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    secure: Boolean(env.SMTP_SECURE),
  },

  telegram: {
    apiId: env.TELEGRAM_API_ID,
    apiHash: env.TELEGRAM_API_HASH,
    session: env.TELEGRAM_SESSION,
    channel: env.TELEGRAM_CHANNEL ?? env.TELEGRAM_CHANNEL_ID,
    configured: Boolean(
      env.TELEGRAM_API_ID &&
      env.TELEGRAM_API_HASH &&
      env.TELEGRAM_SESSION &&
      (env.TELEGRAM_CHANNEL ?? env.TELEGRAM_CHANNEL_ID),
    ),
  },
  mediaMaxBytes: env.MEDIA_MAX_BYTES,
} as const;
