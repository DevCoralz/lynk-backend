import { z } from 'zod';

// Load .env when present (Node 20.12+ built-in; no dotenv dependency).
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

  BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),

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

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
    .join('\n');
  // Fail fast: a misconfigured auth server must never start.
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

  corsOrigins:
    env.CORS_ORIGINS.trim() === '*'
      ? '*'
      : env.CORS_ORIGINS.split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),

  publicAppUrl: env.PUBLIC_APP_URL.replace(/\/$/, ''),
  bcryptRounds: env.BCRYPT_ROUNDS,

  mail: {
    from: env.EMAIL_FROM,
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    secure: Boolean(env.SMTP_SECURE),
  },
} as const;
