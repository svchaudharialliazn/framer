import { z } from 'zod';

/**
 * Schema for every environment variable Reframe depends on. Parsed once at
 * module load (see below) — if a required variable is missing or malformed,
 * this throws at process startup rather than failing later, deep inside a
 * request handler, with a confusing downstream error.
 */
const configSchema = z.object({
  // Database
  DATABASE_URL: z.string().url(),

  // Redis (BullMQ queue + general caching)
  REDIS_URL: z.string(),

  // Upstash Redis REST (used for serverless-friendly rate limiting via
  // @upstash/ratelimit, separate from the BullMQ Redis connection above)
  UPSTASH_REDIS_REST_URL: z.string().url(),
  UPSTASH_REDIS_REST_TOKEN: z.string(),

  // Auth.js
  NEXTAUTH_SECRET: z.string(),
  NEXTAUTH_URL: z.string().url(),
  GOOGLE_CLIENT_ID: z.string(),
  GOOGLE_CLIENT_SECRET: z.string(),

  // Auth.js magic-link email provider
  EMAIL_SERVER_HOST: z.string(),
  EMAIL_SERVER_PORT: z.coerce.number().int(),
  EMAIL_SERVER_USER: z.string(),
  EMAIL_SERVER_PASSWORD: z.string(),
  EMAIL_FROM: z.string(),

  // Cloudflare R2 (S3-compatible object storage for uploaded videos)
  R2_ACCOUNT_ID: z.string(),
  R2_ACCESS_KEY_ID: z.string(),
  R2_SECRET_ACCESS_KEY: z.string(),
  R2_BUCKET_NAME: z.string(),
  R2_ENDPOINT: z.string().url(),

  // LLM provider (Anthropic Claude — vision inference)
  ANTHROPIC_API_KEY: z.string(),

  // Spend / tier / upload limits
  DAILY_SPEND_LIMIT_USD: z.coerce.number().default(50),
  FREE_TIER_MONTHLY_CREDITS: z.coerce.number().int().default(3),
  FREE_TIER_MAX_VIDEO_SECONDS: z.coerce.number().int().default(120),
  MAX_UPLOAD_SIZE_MB: z.coerce.number().int().default(100),

  // Frame sampling / vision batching — dense fixed-interval sampling plus
  // map-reduce batching over Claude vision calls (see llm-client.ts). All
  // have sane defaults; FRAME_BATCH_SIZE in particular is a placeholder
  // pending live verification against Claude's real per-request image limit.
  FRAME_SAMPLE_INTERVAL_SEC: z.coerce.number().positive().default(1),
  MAX_FRAMES_PER_JOB: z.coerce.number().int().positive().default(90),
  FRAME_BATCH_SIZE: z.coerce.number().int().positive().default(4),

  // Feature flags — all default to off in Phase 1.
  // NOTE: deliberately NOT z.coerce.boolean() — Zod's coercion calls
  // Boolean(value), and Boolean("false") is `true` (any non-empty string is
  // truthy in JS). That footgun would silently enable a flag whose .env value
  // is literally the string "false". Instead we accept only the exact
  // strings "true"/"false" and map them explicitly.
  FEATURE_PAYMENTS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  FEATURE_TEAMS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  FEATURE_PUBLIC_API_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // Dev-only auth bypass (see src/lib/dev-auth.ts) — skips Auth.js entirely
  // and auto-provisions a fixed dev User so the app can be exercised with no
  // login page. The .refine() below makes it structurally impossible to
  // boot with this enabled in production.
  DEV_AUTH_BYPASS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
}).refine(
  (cfg) => !(cfg.DEV_AUTH_BYPASS_ENABLED && cfg.NODE_ENV === 'production'),
  { message: 'DEV_AUTH_BYPASS_ENABLED must never be true when NODE_ENV=production' }
);

export type Config = z.infer<typeof configSchema>;

// Parsed once, at module load. Deliberately NOT wrapped in try/catch: a
// missing/invalid environment variable should crash the process at boot,
// not surface as a confusing runtime error the first time the affected
// config value is used.
export const config: Config = configSchema.parse(process.env);

export { configSchema };
