-- AlterTable GuildSettings: private report category + 3-channel SS Verify workflow
ALTER TABLE "GuildSettings"
  ADD COLUMN IF NOT EXISTS "reportCategoryId" TEXT,
  ADD COLUMN IF NOT EXISTS "ssVerifyRoleId" TEXT,
  ADD COLUMN IF NOT EXISTS "ssVerifyCategoryId" TEXT,
  ADD COLUMN IF NOT EXISTS "howToVerifyChannelId" TEXT,
  ADD COLUMN IF NOT EXISTS "verifyHereChannelId" TEXT,
  ADD COLUMN IF NOT EXISTS "confirmedTeamsChannelId" TEXT;

-- CreateTable SsVerifyProgress (tracks unique 4-screenshot verification per user)
CREATE TABLE IF NOT EXISTS "SsVerifyProgress" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "imageSha256" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SsVerifyProgress_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SsVerifyProgress_guildId_imageSha256_key" ON "SsVerifyProgress"("guildId", "imageSha256");
CREATE INDEX IF NOT EXISTS "SsVerifyProgress_guildId_userId_idx" ON "SsVerifyProgress"("guildId", "userId");
ALTER TABLE "SsVerifyProgress" ADD CONSTRAINT "SsVerifyProgress_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;
