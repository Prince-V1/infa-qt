-- AlterTable GuildSettings: configured target accounts for #verify・here OCR verification
ALTER TABLE "GuildSettings"
  ADD COLUMN IF NOT EXISTS "ssVerifyTargets" JSONB NOT NULL DEFAULT '[]'::jsonb;

-- AlterTable SsVerifyProgress: store matched target account + perceptual dHash
ALTER TABLE "SsVerifyProgress"
  ADD COLUMN IF NOT EXISTS "perceptualHash" TEXT,
  ADD COLUMN IF NOT EXISTS "matchedTarget" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "SsVerifyProgress_guildId_userId_matchedTarget_key"
  ON "SsVerifyProgress"("guildId", "userId", "matchedTarget");
