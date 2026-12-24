import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

export function createPrismaClient(databaseUrl?: string): PrismaClient {
  return new PrismaClient(
    databaseUrl
      ? {
          datasources: {
            db: { url: databaseUrl },
          },
        }
      : undefined
  );
}

export const prisma: PrismaClient =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

/**
 * Ensures a Guild and its GuildSettings exist in PostgreSQL.
 * All INFA QT features are unconditionally free for every Discord server.
 */
export async function ensureGuildInitialized(
  db: PrismaClient,
  guildId: string,
  name = 'Discord Server',
  ownerId?: string
) {
  const guild = await db.guild.upsert({
    where: { id: guildId },
    create: {
      id: guildId,
      name,
      ownerId,
      active: true,
    },
    update: {
      name,
      ...(ownerId ? { ownerId } : {}),
      active: true,
    },
  });

  await db.guildSettings.upsert({
    where: { guildId },
    create: { guildId },
    update: {},
  });

  return guild;
}
