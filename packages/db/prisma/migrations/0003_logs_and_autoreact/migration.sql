-- AlterTable GuildSettings for private Server Logs & Owner Auto-React
ALTER TABLE "GuildSettings"
  ADD COLUMN IF NOT EXISTS "logCategoryId" TEXT,
  ADD COLUMN IF NOT EXISTS "messageLogChannelId" TEXT,
  ADD COLUMN IF NOT EXISTS "roleLogChannelId" TEXT,
  ADD COLUMN IF NOT EXISTS "channelLogChannelId" TEXT,
  ADD COLUMN IF NOT EXISTS "voiceLogChannelId" TEXT,
  ADD COLUMN IF NOT EXISTS "memberLogChannelId" TEXT,
  ADD COLUMN IF NOT EXISTS "securityLogChannelId" TEXT,
  ADD COLUMN IF NOT EXISTS "ownerAutoReactEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable AutoReaction
CREATE TABLE IF NOT EXISTS "AutoReaction" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "targetUserId" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AutoReaction_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AutoReaction_guildId_targetUserId_key" ON "AutoReaction"("guildId", "targetUserId");
CREATE INDEX IF NOT EXISTS "AutoReaction_guildId_enabled_idx" ON "AutoReaction"("guildId", "enabled");
ALTER TABLE "AutoReaction" ADD CONSTRAINT "AutoReaction_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;
