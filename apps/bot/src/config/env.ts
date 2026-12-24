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

const BotEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DISCORD_TOKEN: z.string().min(1, 'DISCORD_TOKEN or DISCORD_BOT_TOKEN is required'),
  DISCORD_CLIENT_ID: z.string().min(1, 'DISCORD_CLIENT_ID is required'),
  DISCORD_DEV_GUILD_ID: z.string().optional(),
  OWNER_ID: z.string().default(''),
  BOT_OWNER_IDS: z.string().default(''),
  OCR_PROVIDER: z.enum(['tesseract', 'mock', 'openai', 'gemini']).default('tesseract'),
  AI_VISION_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  YT_COOKIE: z.string().optional(),
  OCR_CONFIDENCE_THRESHOLD: z.coerce.number().min(0).max(100).default(80),
  DEFAULT_TIMEZONE: z.string().default('Asia/Kolkata'),
  NEXT_PUBLIC_APP_URL: z.string().url().optional(),
  BACKEND_API_URL: z.string().url().optional(),
  // Persistent cloud worker & health bridge settings
  PORT: z.coerce.number().int().min(1).max(65535).optional(),
  BOT_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  INTERNAL_API_SECRET: z.string().optional(),
  AUTO_REGISTER_COMMANDS: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  BOT_LOGIN_MAX_RETRIES: z.coerce.number().int().min(1).max(50).default(10),
});

export type BotEnv = z.infer<typeof BotEnvSchema>;

export function loadBotEnv(envSource: NodeJS.ProcessEnv = process.env): BotEnv {
  const normalized: NodeJS.ProcessEnv = {
    ...envSource,
    DISCORD_TOKEN: envSource.DISCORD_TOKEN || envSource.DISCORD_BOT_TOKEN,
    OPENAI_API_KEY: envSource.OPENAI_API_KEY || envSource.AI_VISION_API_KEY,
  };
  const parsed = BotEnvSchema.safeParse(normalized);
  if (!parsed.success) {
    const missing = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid bot environment configuration: ${missing}`);
  }
  return parsed.data;
}

export function parseOwnerIds(...sources: string[]): Set<string> {
  const ids = new Set<string>();
  for (const raw of sources) {
    for (const part of (raw ?? '').split(',')) {
      const cleaned = part.trim();
      if (/^\d{17,20}$/.test(cleaned)) {
        ids.add(cleaned);
      }
    }
  }
  return ids;
}
