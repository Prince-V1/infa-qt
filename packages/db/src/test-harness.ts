import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from './index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface TestDbContext {
  prisma: PrismaClient;
  databaseUrl: string;
  cleanup: () => Promise<void>;
}

async function getFreePort(): Promise<number> {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => rej(new Error('Failed to allocate ephemeral TCP port')));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? rej(err) : res(port)));
    });
  });
}

/**
 * Starts an isolated in-memory PostgreSQL instance via PGlite + PGLiteSocketServer
 * and applies the initial Prisma PostgreSQL migration SQL so tests execute against real Postgres SQL & transactions.
 */
export async function createTestDatabase(): Promise<TestDbContext> {
  const pg = new PGlite();
  await pg.waitReady;

  const migrationsDir = resolve(__dirname, '../prisma/migrations');
  const entries = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  for (const dir of entries) {
    const sqlPath = resolve(migrationsDir, dir, 'migration.sql');
    if (existsSync(sqlPath)) {
      await pg.exec(readFileSync(sqlPath, 'utf8'));
    }
  }

  const port = await getFreePort();
  const server = new PGLiteSocketServer({
    db: pg,
    host: '127.0.0.1',
    port,
  });
  await server.start();

  const databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?schema=public&sslmode=disable&connection_limit=1`;
  const client = createPrismaClient(databaseUrl);
  await client.$connect();

  return {
    prisma: client,
    databaseUrl,
    cleanup: async () => {
      await client.$disconnect();
      await server.stop();
      await pg.close();
    },
  };
}
