-- AlterTable GuildSettings: allow configurable required screenshot count (default 4)
ALTER TABLE "GuildSettings"
  ADD COLUMN IF NOT EXISTS "ssVerifyRequiredCount" INTEGER NOT NULL DEFAULT 4;

-- Allow multiple unique screenshots of the SAME target account (e.g., 4 different Insta accounts following 1 page)
DROP INDEX IF EXISTS "SsVerifyProgress_guildId_userId_matchedTarget_key";
