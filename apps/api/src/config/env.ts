import { z } from 'zod';

const EnvSchema = z.object({
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url().default('redis://localhost:6379'),
  TELEGRAM_WEBHOOK_SECRET: z.string().min(8),
  /** Bot API token used to send replies. Optional so the API can boot without it. */
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  /** Without the leading @. Used for the "connect your Telegram" link sent to the owner. */
  TELEGRAM_BOT_USERNAME: z.string().optional(),
  /**
   * DEV ONLY, off when unset. A connection id (e.g. demo-conn-1): plain private chats with the bot
   * (no Telegram Premium/Business needed) are then handled as customer chats of the shop with that
   * connection id, and replies go out as ordinary bot messages. Never set this in production.
   */
  TELEGRAM_DEV_PLAIN_CONNECTION: z.string().min(1).optional(),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  /** Access token lifetime. Short on purpose: the refresh token keeps people logged in. */
  JWT_TTL_SECONDS: z.coerce.number().int().positive().default(15 * 60),
  REFRESH_TTL_SECONDS: z.coerce.number().int().positive().default(30 * 24 * 60 * 60),
  /** How many reverse proxies sit in front of the API (so rate limits see the real client IP). 0 = none. */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  /** Default monthly AI token budget per shop (input + output). 0 = unlimited. */
  AI_MONTHLY_TOKEN_LIMIT: z.coerce.number().int().min(0).default(3_000_000),
  /** AI replies are off until explicitly enabled (needs Anthropic credentials). */
  AI_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  /** Which LLM backend the agent uses. Anthropic stays the default. */
  LLM_PROVIDER: z.enum(['anthropic', 'gemini']).default('anthropic'),
  /** Google AI Studio key (free tier works). Only read when LLM_PROVIDER=gemini. */
  GEMINI_API_KEY: z.string().optional(),
  /** Architecture doc: cheapest model that passes quality tests. Swap here, not in code. */
  LLM_MODEL: z.string().optional(),
  LLM_EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  /** Wait this long after a customer message so a burst of messages gets one reply. */
  AI_DEBOUNCE_MS: z.coerce.number().int().min(0).default(2500),
  AI_HISTORY_LIMIT: z.coerce.number().int().min(1).max(50).default(20),
  AI_MAX_STEPS: z.coerce.number().int().min(1).max(10).default(6),
  /** Semantic product search. Needs an embeddings provider key; without it search is keyword-only. */
  EMBEDDINGS_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  /** voyage (needs VOYAGE_API_KEY) or gemini (reuses GEMINI_API_KEY, free tier). */
  EMBEDDINGS_PROVIDER: z.enum(['voyage', 'gemini']).default('voyage'),
  VOYAGE_API_KEY: z.string().optional(),
  /** Must produce EMBEDDING_DIMENSIONS (1024) numbers; changing the model re-embeds the catalog. Empty = provider default (voyage-3.5 / gemini-embedding-001). */
  EMBEDDING_MODEL: z.string().optional(),
  /**
   * Voice messages -> text. Any OpenAI-compatible /audio/transcriptions endpoint works (OpenAI,
   * Groq, a self-hosted faster-whisper server). Off by default; voice then shows as "voice message".
   */
  STT_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  STT_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  STT_MODEL: z.string().default('whisper-1'),
  STT_API_KEY: z.string().optional(),
  /** Optional ISO-639-1 hint (e.g. "uz"). Empty = let the model detect (customers mix uz/ru). */
  STT_LANGUAGE: z.string().max(5).optional(),
  /** Longer or bigger voice messages are not transcribed (cost and abuse limit). */
  STT_MAX_SECONDS: z.coerce.number().int().positive().default(120),
  STT_MAX_BYTES: z.coerce.number().int().positive().default(10 * 1024 * 1024),
  /**
   * Instagram (Meta). Without INSTAGRAM_APP_SECRET the webhook answers 503. Page/account access
   * tokens are stored encrypted with SECRETS_KEY (32 random bytes, base64: `openssl rand -base64 32`).
   */
  INSTAGRAM_APP_SECRET: z.string().min(8).optional(),
  INSTAGRAM_VERIFY_TOKEN: z.string().min(8).optional(),
  INSTAGRAM_GRAPH_BASE: z.string().url().default('https://graph.facebook.com/v21.0'),
  SECRETS_KEY: z.string().optional(),
  /** Dashboard origin allowed by CORS and Socket.IO. */
  DASHBOARD_ORIGIN: z.string().default('http://localhost:3001'),
  NODE_ENV: z.string().optional(),
}).superRefine((env, ctx) => {
  // Dev-only shortcut: it makes any private chat with the bot a customer chat. Never allowed in production.
  if (env.NODE_ENV === 'production' && env.TELEGRAM_DEV_PLAIN_CONNECTION) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['TELEGRAM_DEV_PLAIN_CONNECTION'],
      message: 'must not be set when NODE_ENV=production (dev-only setting)',
    });
  }
});
export type Env = z.infer<typeof EnvSchema>;

/** Validate process.env once; crash early with a readable error. Cached. */
let cached: Env | undefined;
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (source === process.env && cached) return cached;
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${JSON.stringify(parsed.error.flatten().fieldErrors)}`);
  }
  if (source === process.env) cached = parsed.data;
  return parsed.data;
}
