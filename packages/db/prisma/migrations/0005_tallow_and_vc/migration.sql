-- AlterTable GuildSettings: persistent stay-in-VC channel
ALTER TABLE "GuildSettings"
  ADD COLUMN IF NOT EXISTS "stayVoiceChannelId" TEXT;

-- CreateTable UserModPermission for Tallow @user granular permissions
CREATE TABLE IF NOT EXISTS "UserModPermission" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "grantedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UserModPermission_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "UserModPermission_guildId_userId_key" ON "UserModPermission"("guildId", "userId");
CREATE INDEX IF NOT EXISTS "UserModPermission_guildId_idx" ON "UserModPermission"("guildId");
ALTER TABLE "UserModPermission" ADD CONSTRAINT "UserModPermission_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;
