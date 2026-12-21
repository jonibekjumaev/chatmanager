import { z } from 'zod';

const EnvSchema = z.object({
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().url(),
  TELEGRAM_WEBHOOK_SECRET: z.string().min(8),
  REDIS_URL: z.string().url().default('redis://localhost:6379'),
});
export type Env = z.infer<typeof EnvSchema>;

/** Validate process.env once at startup; crash early with a readable error. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${JSON.stringify(parsed.error.flatten().fieldErrors)}`);
  }
  return parsed.data;
}
