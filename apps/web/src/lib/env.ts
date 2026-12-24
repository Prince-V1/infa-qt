import { z } from 'zod';

const WebEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: z.string().min(1),
  DISCORD_CLIENT_ID: z.string().min(1),
  DISCORD_CLIENT_SECRET: z.string().min(1),
  DISCORD_REDIRECT_URI: z.string().url(),
  NEXT_PUBLIC_APP_URL: z.string().url(),
  NEXT_PUBLIC_API_URL: z.string().url().optional(),
  BACKEND_API_URL: z.string().url().optional(),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  OWNER_ID: z.string().default(''),
  BOT_OWNER_IDS: z.string().default(''),
  AI_VISION_API_KEY: z.string().optional(),
});

export type WebEnv = z.infer<typeof WebEnvSchema>;

export function getWebEnv(): WebEnv {
  const clean = (v: string | undefined) => v?.replace(/[\r\n\t]+/g, '').trim() || undefined;
  const appUrl = (clean(process.env.NEXT_PUBLIC_APP_URL) || 'http://localhost:3000').replace(/\/+$/, '');
  const parsed = WebEnvSchema.safeParse({
    ...process.env,
    DATABASE_URL: clean(process.env.DATABASE_URL),
    DISCORD_CLIENT_ID: clean(process.env.DISCORD_CLIENT_ID),
    DISCORD_CLIENT_SECRET: clean(process.env.DISCORD_CLIENT_SECRET),
    SESSION_SECRET: clean(process.env.SESSION_SECRET),
    NEXT_PUBLIC_APP_URL: appUrl,
    DISCORD_REDIRECT_URI:
      (clean(process.env.DISCORD_REDIRECT_URI) || `${appUrl}/api/auth/callback`).replace(/\/+$/, ''),
    NEXT_PUBLIC_API_URL: clean(process.env.NEXT_PUBLIC_API_URL),
    BACKEND_API_URL: clean(process.env.BACKEND_API_URL),
  });
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid web dashboard environment configuration: ${details}`);
  }
  return parsed.data;
}

export function getBotOwnerIdSet(raw = `${process.env.OWNER_ID ?? ''},${process.env.BOT_OWNER_IDS ?? ''}`): Set<string> {
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^\d{17,20}$/.test(s))
  );
}
