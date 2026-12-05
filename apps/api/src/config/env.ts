import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');
const int = (def: number) => z.coerce.number().int().positive().default(def);
const effort = z.enum(['low', 'medium', 'high']);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: int(4000),
    DATABASE_URL: z.string().min(1),
    WEB_ORIGIN: z.string().default('http://localhost:3100'),
    STORAGE_DIR: z.string().default('./storage'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    LLM_PROVIDER: z.enum(['anthropic', 'fake']).default('anthropic'),
    EMBEDDING_PROVIDER: z.enum(['voyage', 'fake']).default('voyage'),
    ANTHROPIC_API_KEY: z.string().optional(),
    VOYAGE_API_KEY: z.string().optional(),

    ANSWER_MODEL: z.string().default('claude-opus-5-5'),
    UTILITY_MODEL: z.string().default('claude-haiku-5-5'),
    ANSWER_EFFORT: effort.default('low'),
    FIT_EFFORT: effort.default('medium'),
    EMBEDDING_MODEL: z.string().default('voyage-3.5'),
    EMBEDDING_DIM: int(1024),
    RERANK_ENABLED: bool,
    RERANK_MODEL: z.string().default('rerank-2.5'),

    /** `fixed` exists only so the eval can compare against naive chunking. */
    CHUNK_STRATEGY: z.enum(['section', 'fixed']).default('section'),
    VECTOR_TOP_K: int(20),
    KEYWORD_TOP_K: int(20),
    FINAL_TOP_K: int(8),
    PER_JOB_TOP_N: int(4),

    MAX_UPLOAD_MB: int(5),
    MAX_JOBS_PER_WORKSPACE: int(10),
    DAILY_TOKEN_BUDGET: int(2_000_000),
    RATE_LIMIT_PER_MIN: int(240),
    RATE_LIMIT_CHAT_PER_MIN: int(20),
    RATE_LIMIT_UPLOAD_PER_MIN: int(30),
    /** Workspaces unused for this many days are deleted with their files. 0 keeps them. */
    WORKSPACE_RETENTION_DAYS: z.coerce.number().int().min(0).default(30),
    /** Proxies in front of the API. Needed for per-IP limits behind a load balancer. */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    /** When set, GET /metrics requires `Authorization: Bearer <token>`. */
    METRICS_TOKEN: z.string().min(16).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.LLM_PROVIDER === 'anthropic' && !env.ANTHROPIC_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['ANTHROPIC_API_KEY'],
        message: 'required when LLM_PROVIDER=anthropic (or set LLM_PROVIDER=fake)',
      });
    }
    if (env.EMBEDDING_PROVIDER === 'voyage' && !env.VOYAGE_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['VOYAGE_API_KEY'],
        message: 'required when EMBEDDING_PROVIDER=voyage (or set EMBEDDING_PROVIDER=fake)',
      });
    }
  });

export type Env = z.infer<typeof schema>;

/** Parse and validate. Throws one readable error listing every problem. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  // Treat empty strings (KEY= in a .env file) as unset so defaults apply.
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ''));
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  return result.data;
}

/**
 * Load .env files (repo root first, then apps/api) and validate.
 * Real environment variables always win over file values.
 */
export function loadEnv(): Env {
  loadDotenv({
    path: [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')],
    quiet: true,
  });
  return parseEnv(process.env);
}
