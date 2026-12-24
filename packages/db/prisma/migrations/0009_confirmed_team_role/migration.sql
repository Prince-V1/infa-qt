-- AlterTable GuildSettings: Confirmed Team role + sequential team counter
ALTER TABLE "GuildSettings"
  ADD COLUMN IF NOT EXISTS "confirmedTeamRoleId" TEXT,
  ADD COLUMN IF NOT EXISTS "confirmedTeamCounter" INTEGER NOT NULL DEFAULT 0;

-- CreateTable ConfirmedTeam (unique team number, unique owner, AND unique normalized team name per guild)
CREATE TABLE IF NOT EXISTS "ConfirmedTeam" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "teamNumber" INTEGER NOT NULL,
    "teamName" TEXT NOT NULL,
    "teamNameNormalized" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ConfirmedTeam_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ConfirmedTeam_guildId_teamNumber_key" ON "ConfirmedTeam"("guildId", "teamNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "ConfirmedTeam_guildId_ownerId_key" ON "ConfirmedTeam"("guildId", "ownerId");
CREATE UNIQUE INDEX IF NOT EXISTS "ConfirmedTeam_guildId_teamNameNormalized_key" ON "ConfirmedTeam"("guildId", "teamNameNormalized");
CREATE INDEX IF NOT EXISTS "ConfirmedTeam_guildId_idx" ON "ConfirmedTeam"("guildId");
ALTER TABLE "ConfirmedTeam" ADD CONSTRAINT "ConfirmedTeam_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;
