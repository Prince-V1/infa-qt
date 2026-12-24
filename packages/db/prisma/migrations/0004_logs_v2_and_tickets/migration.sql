-- AlterTable GuildSettings: 8-channel private server logs + viewer access lists
ALTER TABLE "GuildSettings"
  ADD COLUMN IF NOT EXISTS "logViewerRoleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "logViewerUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "emojiLogChannelId" TEXT,
  ADD COLUMN IF NOT EXISTS "reactionLogChannelId" TEXT;

-- CreateEnum TicketStatus
DO $$ BEGIN
  CREATE TYPE "TicketStatus" AS ENUM ('OPEN', 'CLOSED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- CreateTable TicketConfig
CREATE TABLE IF NOT EXISTS "TicketConfig" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "panelChannelId" TEXT NOT NULL,
    "panelMessageId" TEXT,
    "categoryId" TEXT,
    "staffRoleId" TEXT,
    "transcriptChannelId" TEXT,
    "title" TEXT NOT NULL DEFAULT 'Support Tickets',
    "description" TEXT NOT NULL DEFAULT 'Click the button below to open a private ticket with staff.',
    "ticketCounter" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TicketConfig_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "TicketConfig_guildId_key" ON "TicketConfig"("guildId");
ALTER TABLE "TicketConfig" ADD CONSTRAINT "TicketConfig_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable Ticket
CREATE TABLE IF NOT EXISTS "Ticket" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "ticketNumber" INTEGER NOT NULL,
    "channelId" TEXT NOT NULL,
    "openerId" TEXT NOT NULL,
    "subject" TEXT,
    "status" "TicketStatus" NOT NULL DEFAULT 'OPEN',
    "claimedBy" TEXT,
    "closedBy" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Ticket_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Ticket_channelId_key" ON "Ticket"("channelId");
CREATE INDEX IF NOT EXISTS "Ticket_guildId_status_idx" ON "Ticket"("guildId", "status");
CREATE INDEX IF NOT EXISTS "Ticket_guildId_openerId_status_idx" ON "Ticket"("guildId", "openerId", "status");
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;
