import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import type { PrismaClient } from '@infa-qt/db';
import { createLogger } from '@infa-qt/shared';
import { getAllowedOrigins, type ApiEnv } from './config/env.js';
import { BotBridgeClient } from './lib/botBridge.js';
import { createAuthRouter } from './routes/auth.js';
import { createGuildsRouter } from './routes/guilds.js';

export function createApiApp(env: ApiEnv, db: PrismaClient) {
  const logger = createLogger('api', env.LOG_LEVEL);
  const botBridge = new BotBridgeClient(env.BOT_INTERNAL_URL, env.INTERNAL_API_SECRET, logger);
  const allowedOrigins = getAllowedOrigins(env);

  const app = express();
  app.set('trust proxy', 1);

  // Security headers
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  // Production CORS — strict allowlist driven by env vars
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true); // server-to-server / curl / health checks
        const clean = origin.replace(/\/$/, '');
        if (allowedOrigins.includes(clean)) {
          return callback(null, true);
        }
        return callback(new Error(`Origin ${origin} not allowed by CORS policy.`));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));

  // Global API rate limiter
  const apiLimiter = rateLimit({
    windowMs: 60_000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests, please slow down.' },
  });
  app.use('/api', apiLimiter);

  // Health & readiness endpoints (used by Render & uptime monitors)
  const healthHandler = async (_req: Request, res: Response) => {
    const t0 = Date.now();
    let dbOk = false;
    let dbLatencyMs: number | null = null;
    try {
      await db.$queryRaw`SELECT 1`;
      dbOk = true;
      dbLatencyMs = Date.now() - t0;
    } catch {
      dbOk = false;
    }

    const bot = await botBridge.checkHealth();
    const overallOk = dbOk;

    res.status(overallOk ? 200 : 503).json({
      status: overallOk ? 'ok' : 'degraded',
      service: 'infa-qt-api',
      uptimeSec: Math.floor(process.uptime()),
      database: { status: dbOk ? 'connected' : 'unreachable', latencyMs: dbLatencyMs },
      bot,
      timestamp: new Date().toISOString(),
    });
  };

  app.get('/health', healthHandler);
  app.get('/ready', healthHandler);
  app.get('/api/health', healthHandler);

  // Feature routes
  app.use('/api/auth', createAuthRouter(env, db));
  app.use('/api/guilds', createGuildsRouter(env, db, botBridge));

  // 404 fallback
  app.use((_req, res) => {
    res.status(404).json({ error: 'Endpoint not found.' });
  });

  // Centralized error handler (no stack traces leaked in production)
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (err.message.includes('not allowed by CORS')) {
      res.status(403).json({ error: 'CORS origin denied.' });
      return;
    }
    logger.error({ err }, 'Unhandled API error');
    res.status(500).json({
      error: env.NODE_ENV === 'production' ? 'Internal server error.' : err.message,
    });
  });

  return { app, logger, botBridge };
}
