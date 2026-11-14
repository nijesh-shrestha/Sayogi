import { z } from 'zod';

const configSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'staging', 'production'])
    .default('development'),
  BACKEND_PORT: z.coerce.number().int().positive().max(65535).default(4000),
  FRONTEND_ORIGIN: z.string().url().default('http://localhost:3000'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().url().default('redis://localhost:6379'),
  SESSION_SECRET: z.string().min(32),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM_EMAIL: z.string().optional(),
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  SUPABASE_PROVIDER_DOCUMENT_BUCKET: z.string().min(1).optional(),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(
      `Invalid environment configuration: ${parsed.error.issues
        .map((issue) => issue.path.join('.'))
        .join(', ')}`,
    );
  }
  if (
    parsed.data.NODE_ENV === 'production' &&
    (!parsed.data.STRIPE_SECRET_KEY || !parsed.data.STRIPE_WEBHOOK_SECRET)
  ) {
    throw new Error(
      'Production requires STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET',
    );
  }
  if (
    parsed.data.NODE_ENV === 'production' &&
    (!parsed.data.SUPABASE_URL ||
      !parsed.data.SUPABASE_SERVICE_ROLE_KEY ||
      !parsed.data.SUPABASE_PROVIDER_DOCUMENT_BUCKET)
  ) {
    throw new Error(
      'Production requires Supabase provider document storage configuration',
    );
  }
  return parsed.data;
}
