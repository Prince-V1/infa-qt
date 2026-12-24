import { prisma } from '@infa-qt/db';
import { createApiApp } from './app.js';
import { loadApiEnv } from './config/env.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForDatabase(maxAttempts = 10): Promise<void> {
  for (let i = 1; i <= maxAttempts; i++) {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return;
    } catch (err) {
      if (i === maxAttempts) throw err;
      await sleep(Math.min(15_000, 1000 * 2 ** (i - 1)));
    }
  }
}

async function bootstrap() {
  const env = loadApiEnv();
  const { app, logger } = createApiApp(env, prisma);

  await waitForDatabase();

  const server = app.listen(env.PORT, '0.0.0.0', () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'INFA QT Express API listening');
  });

  let shuttingDown = false;
  const shutdown = async (signal: string, code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down INFA QT Express API cleanly...');

    const timeout = setTimeout(() => process.exit(code || 1), 10_000);
    timeout.unref();

    server.close(async () => {
      await prisma.$disconnect().catch(() => undefined);
      clearTimeout(timeout);
      process.exit(code);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT', 0));
  process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
  process.on('unhandledRejection', (reason) => {
    logger.error({ reason }, 'Unhandled API promise rejection');
  });
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'Uncaught API exception; shutting down');
    void shutdown('uncaughtException', 1);
  });
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Fatal API bootstrap error:', err);
  process.exit(1);
});
