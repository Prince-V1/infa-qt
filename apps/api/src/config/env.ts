import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __envDir = dirname(fileURLToPath(import.meta.url));
const rootEnvPath = resolve(__envDir, '../../../../.env');
dotenv.config();
if (existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath, override: false });
}

const ApiEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DISCORD_CLIENT_ID: z.string().min(1, 'DISCORD_CLIENT_ID is required'),
  DISCORD_CLIENT_SECRET: z.string().min(1, 'DISCORD_CLIENT_SECRET is required'),
  DISCORD_TOKEN: z.string().optional(),
  DISCORD_REDIRECT_URI: z.string().url('DISCORD_REDIRECT_URI must be a valid URL'),
  DASHBOARD_URL: z.string().url('DASHBOARD_URL must be a valid URL'),
  ALLOWED_ORIGINS: z.string().default(''),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  OWNER_ID: z.string().default(''),
  BOT_OWNER_IDS: z.string().default(''),
  BOT_INTERNAL_URL: z.string().url().optional(),
  INTERNAL_API_SECRET: z.string().optional(),
  COOKIE_SAME_SITE: z.enum(['lax', 'none', 'strict']).optional(),
  AI_VISION_API_KEY: z.string().optional(),
});

export type ApiEnv = z.infer<typeof ApiEnvSchema>;

export function loadApiEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  const normalized: NodeJS.ProcessEnv = {
    ...source,
    DISCORD_TOKEN: source.DISCORD_TOKEN || source.DISCORD_BOT_TOKEN,
    DASHBOARD_URL: source.DASHBOARD_URL || source.NEXT_PUBLIC_APP_URL || 'http://localhost:3000',
    DISCORD_REDIRECT_URI:
      source.DISCORD_REDIRECT_URI ||
      `${(source.DASHBOARD_URL || source.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/$/, '')}/api/auth/callback`,
    BOT_INTERNAL_URL: source.BOT_INTERNAL_URL || undefined,
  };

  const parsed = ApiEnvSchema.safeParse(normalized);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid API environment configuration: ${details}`);
  }
  return parsed.data;
}

export function getAllowedOrigins(env: ApiEnv): string[] {
  const set = new Set<string>();
  set.add(env.DASHBOARD_URL.replace(/\/$/, ''));
  for (const raw of env.ALLOWED_ORIGINS.split(',')) {
    const clean = raw.trim().replace(/\/$/, '');
    if (clean) set.add(clean);
  }
  return [...set];
}

export function getOwnerIdSet(env: ApiEnv): Set<string> {
  const ids = new Set<string>();
  for (const raw of [env.OWNER_ID, env.BOT_OWNER_IDS]) {
    for (const part of raw.split(',')) {
      const clean = part.trim();
      if (/^\d{17,20}$/.test(clean)) ids.add(clean);
    }
  }
  return ids;
}
