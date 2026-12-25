-- ManagedTournament suite (TTournament Setup)
CREATE TABLE IF NOT EXISTS "ManagedTournament" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "shortCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "gameName" TEXT NOT NULL DEFAULT 'BGMI',
    "mode" TEXT NOT NULL DEFAULT 'SQUAD',
    "perspective" TEXT NOT NULL DEFAULT 'TPP',
    "totalSlots" INTEGER,
    "displaySlots" TEXT NOT NULL DEFAULT 'Limited',
    "prizePool" TEXT NOT NULL,
    "instaHandle" TEXT NOT NULL DEFAULT 'infernoarc.in',
    "requiredSsCount" INTEGER NOT NULL DEFAULT 4,
    "ssVerifyRoleId" TEXT NOT NULL,
    "confirmedTeamRoleId" TEXT NOT NULL,
    "publicCategoryId" TEXT NOT NULL,
    "privateCategoryId" TEXT NOT NULL,
    "infoChannelId" TEXT NOT NULL,
    "updateChannelId" TEXT NOT NULL,
    "scheduleChannelId" TEXT NOT NULL,
    "roadmapChannelId" TEXT NOT NULL,
    "howToRegisterChannelId" TEXT NOT NULL,
    "ssVerifyChannelId" TEXT NOT NULL,
    "registerHereChannelId" TEXT NOT NULL,
    "slotManagerChannelId" TEXT NOT NULL,
    "queriesChannelId" TEXT NOT NULL,
    "confirmedTeamsChannelId" TEXT NOT NULL,
    "slotManagerMessageId" TEXT,
    "groupsPublic" BOOLEAN NOT NULL DEFAULT false,
    "nextTeamNumber" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ManagedTournament_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ManagedTournament_guildId_prefix_key" ON "ManagedTournament"("guildId", "prefix");
CREATE INDEX IF NOT EXISTS "ManagedTournament_guildId_idx" ON "ManagedTournament"("guildId");
ALTER TABLE "ManagedTournament" ADD CONSTRAINT "ManagedTournament_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "ManagedTournamentGroup" (
    "id" TEXT NOT NULL,
    "tourneyId" TEXT NOT NULL,
    "groupNumber" INTEGER NOT NULL,
    "channelId" TEXT NOT NULL,
    "embedMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ManagedTournamentGroup_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ManagedTournamentGroup_tourneyId_groupNumber_key" ON "ManagedTournamentGroup"("tourneyId", "groupNumber");
CREATE INDEX IF NOT EXISTS "ManagedTournamentGroup_tourneyId_idx" ON "ManagedTournamentGroup"("tourneyId");
ALTER TABLE "ManagedTournamentGroup" ADD CONSTRAINT "ManagedTournamentGroup_tourneyId_fkey" FOREIGN KEY ("tourneyId") REFERENCES "ManagedTournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "ManagedTournamentTeam" (
    "id" TEXT NOT NULL,
    "tourneyId" TEXT NOT NULL,
    "teamNumber" INTEGER NOT NULL,
    "teamName" TEXT NOT NULL,
    "teamNameNormalized" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "playerIds" TEXT[],
    "groupNumber" INTEGER NOT NULL,
    "slotNumber" INTEGER NOT NULL,
    "registerMessageId" TEXT,
    "confirmedLogMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ManagedTournamentTeam_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ManagedTournamentTeam_tourneyId_teamNumber_key" ON "ManagedTournamentTeam"("tourneyId", "teamNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "ManagedTournamentTeam_tourneyId_teamNameNormalized_key" ON "ManagedTournamentTeam"("tourneyId", "teamNameNormalized");
CREATE UNIQUE INDEX IF NOT EXISTS "ManagedTournamentTeam_tourneyId_ownerId_key" ON "ManagedTournamentTeam"("tourneyId", "ownerId");
CREATE UNIQUE INDEX IF NOT EXISTS "ManagedTournamentTeam_tourneyId_groupNumber_slotNumber_key" ON "ManagedTournamentTeam"("tourneyId", "groupNumber", "slotNumber");
CREATE INDEX IF NOT EXISTS "ManagedTournamentTeam_tourneyId_groupNumber_idx" ON "ManagedTournamentTeam"("tourneyId", "groupNumber");
ALTER TABLE "ManagedTournamentTeam" ADD CONSTRAINT "ManagedTournamentTeam_tourneyId_fkey" FOREIGN KEY ("tourneyId") REFERENCES "ManagedTournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "ManagedTournamentPlayerTag" (
    "id" TEXT NOT NULL,
    "tourneyId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "discordUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ManagedTournamentPlayerTag_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ManagedTournamentPlayerTag_tourneyId_discordUserId_key" ON "ManagedTournamentPlayerTag"("tourneyId", "discordUserId");
CREATE INDEX IF NOT EXISTS "ManagedTournamentPlayerTag_tourneyId_idx" ON "ManagedTournamentPlayerTag"("tourneyId");
ALTER TABLE "ManagedTournamentPlayerTag" ADD CONSTRAINT "ManagedTournamentPlayerTag_tourneyId_fkey" FOREIGN KEY ("tourneyId") REFERENCES "ManagedTournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ManagedTournamentPlayerTag" ADD CONSTRAINT "ManagedTournamentPlayerTag_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "ManagedTournamentTeam"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "ManagedTournamentSsProgress" (
    "id" TEXT NOT NULL,
    "tourneyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "imageSha256" TEXT NOT NULL,
    "perceptualHash" TEXT,
    "messageId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ManagedTournamentSsProgress_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ManagedTournamentSsProgress_tourneyId_imageSha256_key" ON "ManagedTournamentSsProgress"("tourneyId", "imageSha256");
CREATE INDEX IF NOT EXISTS "ManagedTournamentSsProgress_tourneyId_userId_idx" ON "ManagedTournamentSsProgress"("tourneyId", "userId");
ALTER TABLE "ManagedTournamentSsProgress" ADD CONSTRAINT "ManagedTournamentSsProgress_tourneyId_fkey" FOREIGN KEY ("tourneyId") REFERENCES "ManagedTournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;
