-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "ScrimStatus" AS ENUM ('DRAFT', 'OPEN', 'CLOSED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SlotStatus" AS ENUM ('AVAILABLE', 'RESERVED', 'CONFIRMED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RegistrationStatus" AS ENUM ('CONFIRMED', 'WAITLISTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TeamMemberRole" AS ENUM ('IGL', 'ASSAULTER', 'SUPPORT', 'SNIPER', 'SUBSTITUTE');

-- CreateEnum
CREATE TYPE "TournamentStatus" AS ENUM ('DRAFT', 'OPEN', 'CLOSED', 'ONGOING', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TeamStatus" AS ENUM ('CONFIRMED', 'DISQUALIFIED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "MatchStatus" AS ENUM ('SCHEDULED', 'LIVE', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ResultSource" AS ENUM ('MANUAL', 'AI_OCR', 'PT_MAKER');

-- CreateEnum
CREATE TYPE "VerificationContext" AS ENUM ('SCRIM', 'TOURNAMENT');

-- CreateEnum
CREATE TYPE "VerificationStatus" AS ENUM ('PENDING_REVIEW', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "IdpContext" AS ENUM ('SCRIM', 'TOURNAMENT', 'CUSTOM');

-- CreateEnum
CREATE TYPE "IdpStatus" AS ENUM ('ACTIVE', 'DELETED', 'FAILED');

-- CreateEnum
CREATE TYPE "PanelMode" AS ENUM ('BUTTON', 'REACTION');

-- CreateEnum
CREATE TYPE "PanelStatus" AS ENUM ('ACTIVE', 'CLOSED');

-- CreateEnum
CREATE TYPE "ReportTargetType" AS ENUM ('PLAYER', 'TEAM');

-- CreateEnum
CREATE TYPE "ReportStatus" AS ENUM ('OPEN', 'INVESTIGATING', 'RESOLVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "ScheduledJobType" AS ENUM ('SCRIM_OPEN', 'SCRIM_CLOSE', 'SCRIM_REMINDER', 'TOURNAMENT_CLOSE', 'IDP_CLEANUP', 'REMINDER_FIRE');

-- CreateEnum
CREATE TYPE "ScheduledJobStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "globalName" TEXT,
    "avatarUrl" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Guild" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "iconUrl" TEXT,
    "ownerId" TEXT,
    "prefix" TEXT NOT NULL DEFAULT '!',
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Guild_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GuildSettings" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "modLogChannelId" TEXT,
    "scrimLogChannelId" TEXT,
    "idpLogChannelId" TEXT,
    "reportChannelId" TEXT,
    "welcomeChannelId" TEXT,
    "welcomeMessage" TEXT,
    "scrimCategoryId" TEXT,
    "tournamentCategoryId" TEXT,
    "managerRoleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "moderatorRoleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "automodEnabled" BOOLEAN NOT NULL DEFAULT false,
    "automodConfig" JSONB NOT NULL DEFAULT '{}',
    "defaultScoringPresetId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GuildSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommandPermission" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "allowedRoleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "deniedRoleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "requireDiscordPerms" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommandPermission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Team" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "tag" TEXT,
    "iglUserId" TEXT NOT NULL,
    "contactInfo" TEXT,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "matchesPlayed" INTEGER NOT NULL DEFAULT 0,
    "totalFinishes" INTEGER NOT NULL DEFAULT 0,
    "totalPoints" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "wwcdCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamMember" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "userId" TEXT,
    "ign" TEXT NOT NULL,
    "inGameId" TEXT,
    "role" "TeamMemberRole" NOT NULL DEFAULT 'ASSAULTER',
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlayerProfile" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ign" TEXT NOT NULL,
    "inGameId" TEXT,
    "matchesPlayed" INTEGER NOT NULL DEFAULT 0,
    "totalFinishes" INTEGER NOT NULL DEFAULT 0,
    "wwcdCount" INTEGER NOT NULL DEFAULT 0,
    "totalPoints" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "verifiedBy" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlayerProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScrimConfig" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "registrationChannelIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "slotlistChannelId" TEXT NOT NULL,
    "defaultMaxSlots" INTEGER NOT NULL DEFAULT 20,
    "reservedSlotsCount" INTEGER NOT NULL DEFAULT 0,
    "minPlayersPerTeam" INTEGER NOT NULL DEFAULT 4,
    "maxPlayersPerTeam" INTEGER NOT NULL DEFAULT 5,
    "requiredRoleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "customRegMessage" TEXT,
    "autoAllocate" BOOLEAN NOT NULL DEFAULT true,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScrimConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Scrim" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "configId" TEXT,
    "name" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "regOpensAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "regClosesAt" TIMESTAMP(3) NOT NULL,
    "maxSlots" INTEGER NOT NULL,
    "reservedSlotsCount" INTEGER NOT NULL DEFAULT 0,
    "minPlayersPerTeam" INTEGER NOT NULL DEFAULT 4,
    "maxPlayersPerTeam" INTEGER NOT NULL DEFAULT 5,
    "requiredRoleId" TEXT,
    "requiredRoleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "registrationChannelId" TEXT NOT NULL,
    "slotlistChannelId" TEXT NOT NULL,
    "slotlistMessageId" TEXT,
    "cancelClaimMessageId" TEXT,
    "matchInfo" TEXT,
    "status" "ScrimStatus" NOT NULL DEFAULT 'OPEN',
    "reminderSentAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Scrim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScrimSlot" (
    "id" TEXT NOT NULL,
    "scrimId" TEXT NOT NULL,
    "slotNumber" INTEGER NOT NULL,
    "status" "SlotStatus" NOT NULL DEFAULT 'AVAILABLE',
    "isReserved" BOOLEAN NOT NULL DEFAULT false,
    "reservedLabel" TEXT,
    "registrationId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScrimSlot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SlotReservation" (
    "id" TEXT NOT NULL,
    "scrimId" TEXT NOT NULL,
    "slotNumber" INTEGER NOT NULL,
    "teamName" TEXT NOT NULL,
    "reservedForDiscordId" TEXT,
    "reservedBy" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SlotReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScrimRegistration" (
    "id" TEXT NOT NULL,
    "scrimId" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "teamId" TEXT,
    "teamName" TEXT NOT NULL,
    "normalizedTeamName" TEXT NOT NULL,
    "iglDiscordId" TEXT NOT NULL,
    "contactInfo" TEXT,
    "roster" JSONB NOT NULL,
    "status" "RegistrationStatus" NOT NULL DEFAULT 'CONFIRMED',
    "registeredBy" TEXT NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScrimRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScrimBan" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "discordId" TEXT,
    "teamTag" TEXT,
    "reason" TEXT NOT NULL,
    "bannedBy" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScrimBan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScoringPreset" (
    "id" TEXT NOT NULL,
    "guildId" TEXT,
    "name" TEXT NOT NULL,
    "finishPointValue" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "placementPoints" JSONB NOT NULL,
    "tieBreakers" JSONB NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScoringPreset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Tournament" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "maxTeams" INTEGER NOT NULL,
    "groupCount" INTEGER NOT NULL DEFAULT 1,
    "regClosesAt" TIMESTAMP(3),
    "registrationChannelId" TEXT,
    "announcementChannelId" TEXT,
    "standingsChannelId" TEXT,
    "scoringPresetId" TEXT,
    "customScoringRules" JSONB,
    "status" "TournamentStatus" NOT NULL DEFAULT 'OPEN',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Tournament_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentGroup" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "groupNumber" INTEGER NOT NULL,
    "maxTeams" INTEGER NOT NULL,

    CONSTRAINT "TournamentGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentTeam" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "groupId" TEXT,
    "slotNumber" INTEGER,
    "teamName" TEXT NOT NULL,
    "normalizedTeamName" TEXT NOT NULL,
    "iglDiscordId" TEXT NOT NULL,
    "roster" JSONB NOT NULL,
    "status" "TeamStatus" NOT NULL DEFAULT 'CONFIRMED',
    "registeredBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TournamentTeam_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentMatch" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "groupId" TEXT,
    "matchNumber" INTEGER NOT NULL,
    "mapName" TEXT,
    "scheduledAt" TIMESTAMP(3),
    "status" "MatchStatus" NOT NULL DEFAULT 'SCHEDULED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TournamentMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MatchResult" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "placement" INTEGER NOT NULL,
    "finishes" INTEGER NOT NULL,
    "placementPoints" DOUBLE PRECISION NOT NULL,
    "finishPoints" DOUBLE PRECISION NOT NULL,
    "totalPoints" DOUBLE PRECISION NOT NULL,
    "adjustmentPoints" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "adjustmentReason" TEXT,
    "verifiedBy" TEXT,
    "source" "ResultSource" NOT NULL DEFAULT 'MANUAL',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MatchResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PointsTable" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "tournamentId" TEXT,
    "title" TEXT NOT NULL,
    "scoringPresetId" TEXT,
    "customScoringRules" JSONB,
    "publishedChannelId" TEXT,
    "publishedMessageId" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PointsTable_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PointsTableEntry" (
    "id" TEXT NOT NULL,
    "pointsTableId" TEXT NOT NULL,
    "teamName" TEXT NOT NULL,
    "normalizedTeamName" TEXT NOT NULL,
    "matchScores" JSONB NOT NULL DEFAULT '[]',
    "totalPlacementPoints" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "totalFinishPoints" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "adjustmentPoints" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "totalPoints" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "wwcdCount" INTEGER NOT NULL DEFAULT 0,
    "bestMatchPoints" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "latestPlacement" INTEGER,
    "rank" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PointsTableEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScreenshotVerification" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "contextType" "VerificationContext" NOT NULL,
    "contextId" TEXT NOT NULL,
    "matchId" TEXT,
    "submittedBy" TEXT NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "imageSha256" TEXT,
    "provider" TEXT NOT NULL,
    "extractedRows" JSONB NOT NULL,
    "anomalies" JSONB NOT NULL,
    "confidenceScore" DOUBLE PRECISION NOT NULL,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "reviewedBy" TEXT,
    "reviewNotes" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScreenshotVerification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdpDispatch" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "contextType" "IdpContext" NOT NULL,
    "contextId" TEXT,
    "channelId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "allowedRoleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "dispatchedBy" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "status" "IdpStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdpDispatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RegistrationPanel" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "mode" "PanelMode" NOT NULL DEFAULT 'BUTTON',
    "emoji" TEXT,
    "maxEntries" INTEGER NOT NULL,
    "allowedRoleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "autoRoleId" TEXT,
    "customConfirmMessage" TEXT,
    "channelId" TEXT NOT NULL,
    "messageId" TEXT,
    "linkedScrimId" TEXT,
    "linkedTournamentId" TEXT,
    "status" "PanelStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RegistrationPanel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RegistrationPanelEntry" (
    "id" TEXT NOT NULL,
    "panelId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "teamName" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RegistrationPanelEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Report" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "reportCode" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "targetType" "ReportTargetType" NOT NULL,
    "targetRef" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "evidenceUrls" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "ReportStatus" NOT NULL DEFAULT 'OPEN',
    "assignedModId" TEXT,
    "resolutionNote" TEXT,
    "history" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Report_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Reminder" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "remindAt" TIMESTAMP(3) NOT NULL,
    "intervalMinutes" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastTriggeredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Reminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScheduledJob" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "jobType" "ScheduledJobType" NOT NULL,
    "targetId" TEXT NOT NULL,
    "runAt" TIMESTAMP(3) NOT NULL,
    "payload" JSONB,
    "status" "ScheduledJobStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScheduledJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "targetId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GuildSettings_guildId_key" ON "GuildSettings"("guildId");

-- CreateIndex
CREATE UNIQUE INDEX "CommandPermission_guildId_action_key" ON "CommandPermission"("guildId", "action");

-- CreateIndex
CREATE INDEX "Team_guildId_iglUserId_idx" ON "Team"("guildId", "iglUserId");

-- CreateIndex
CREATE UNIQUE INDEX "Team_guildId_normalizedName_key" ON "Team"("guildId", "normalizedName");

-- CreateIndex
CREATE INDEX "TeamMember_userId_idx" ON "TeamMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamMember_teamId_ign_key" ON "TeamMember"("teamId", "ign");

-- CreateIndex
CREATE INDEX "PlayerProfile_guildId_totalPoints_idx" ON "PlayerProfile"("guildId", "totalPoints");

-- CreateIndex
CREATE UNIQUE INDEX "PlayerProfile_guildId_userId_key" ON "PlayerProfile"("guildId", "userId");

-- CreateIndex
CREATE INDEX "ScrimConfig_guildId_active_idx" ON "ScrimConfig"("guildId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "ScrimConfig_guildId_name_key" ON "ScrimConfig"("guildId", "name");

-- CreateIndex
CREATE INDEX "Scrim_guildId_status_idx" ON "Scrim"("guildId", "status");

-- CreateIndex
CREATE INDEX "Scrim_regClosesAt_idx" ON "Scrim"("regClosesAt");

-- CreateIndex
CREATE UNIQUE INDEX "ScrimSlot_registrationId_key" ON "ScrimSlot"("registrationId");

-- CreateIndex
CREATE INDEX "ScrimSlot_scrimId_status_idx" ON "ScrimSlot"("scrimId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ScrimSlot_scrimId_slotNumber_key" ON "ScrimSlot"("scrimId", "slotNumber");

-- CreateIndex
CREATE INDEX "SlotReservation_scrimId_reservedForDiscordId_idx" ON "SlotReservation"("scrimId", "reservedForDiscordId");

-- CreateIndex
CREATE UNIQUE INDEX "SlotReservation_scrimId_slotNumber_key" ON "SlotReservation"("scrimId", "slotNumber");

-- CreateIndex
CREATE INDEX "ScrimRegistration_scrimId_normalizedTeamName_status_idx" ON "ScrimRegistration"("scrimId", "normalizedTeamName", "status");

-- CreateIndex
CREATE INDEX "ScrimRegistration_scrimId_iglDiscordId_status_idx" ON "ScrimRegistration"("scrimId", "iglDiscordId", "status");

-- CreateIndex
CREATE INDEX "ScrimBan_guildId_active_idx" ON "ScrimBan"("guildId", "active");

-- CreateIndex
CREATE INDEX "ScrimBan_guildId_discordId_idx" ON "ScrimBan"("guildId", "discordId");

-- CreateIndex
CREATE INDEX "Tournament_guildId_status_idx" ON "Tournament"("guildId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentGroup_tournamentId_groupNumber_key" ON "TournamentGroup"("tournamentId", "groupNumber");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentTeam_tournamentId_normalizedTeamName_key" ON "TournamentTeam"("tournamentId", "normalizedTeamName");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentTeam_tournamentId_iglDiscordId_key" ON "TournamentTeam"("tournamentId", "iglDiscordId");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentMatch_tournamentId_groupId_matchNumber_key" ON "TournamentMatch"("tournamentId", "groupId", "matchNumber");

-- CreateIndex
CREATE UNIQUE INDEX "MatchResult_matchId_teamId_key" ON "MatchResult"("matchId", "teamId");

-- CreateIndex
CREATE INDEX "PointsTable_guildId_createdAt_idx" ON "PointsTable"("guildId", "createdAt");

-- CreateIndex
CREATE INDEX "PointsTableEntry_pointsTableId_rank_idx" ON "PointsTableEntry"("pointsTableId", "rank");

-- CreateIndex
CREATE UNIQUE INDEX "PointsTableEntry_pointsTableId_normalizedTeamName_key" ON "PointsTableEntry"("pointsTableId", "normalizedTeamName");

-- CreateIndex
CREATE INDEX "ScreenshotVerification_guildId_status_idx" ON "ScreenshotVerification"("guildId", "status");

-- CreateIndex
CREATE INDEX "ScreenshotVerification_guildId_imageSha256_idx" ON "ScreenshotVerification"("guildId", "imageSha256");

-- CreateIndex
CREATE INDEX "IdpDispatch_status_expiresAt_idx" ON "IdpDispatch"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "IdpDispatch_guildId_idx" ON "IdpDispatch"("guildId");

-- CreateIndex
CREATE INDEX "RegistrationPanel_guildId_status_idx" ON "RegistrationPanel"("guildId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RegistrationPanelEntry_panelId_userId_key" ON "RegistrationPanelEntry"("panelId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Report_reportCode_key" ON "Report"("reportCode");

-- CreateIndex
CREATE INDEX "Report_guildId_status_idx" ON "Report"("guildId", "status");

-- CreateIndex
CREATE INDEX "Reminder_active_remindAt_idx" ON "Reminder"("active", "remindAt");

-- CreateIndex
CREATE INDEX "ScheduledJob_status_runAt_idx" ON "ScheduledJob"("status", "runAt");

-- CreateIndex
CREATE INDEX "ScheduledJob_targetId_jobType_idx" ON "ScheduledJob"("targetId", "jobType");

-- CreateIndex
CREATE INDEX "AuditLog_guildId_createdAt_idx" ON "AuditLog"("guildId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_guildId_module_idx" ON "AuditLog"("guildId", "module");

-- AddForeignKey
ALTER TABLE "GuildSettings" ADD CONSTRAINT "GuildSettings_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommandPermission" ADD CONSTRAINT "CommandPermission_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlayerProfile" ADD CONSTRAINT "PlayerProfile_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlayerProfile" ADD CONSTRAINT "PlayerProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScrimConfig" ADD CONSTRAINT "ScrimConfig_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Scrim" ADD CONSTRAINT "Scrim_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Scrim" ADD CONSTRAINT "Scrim_configId_fkey" FOREIGN KEY ("configId") REFERENCES "ScrimConfig"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScrimSlot" ADD CONSTRAINT "ScrimSlot_scrimId_fkey" FOREIGN KEY ("scrimId") REFERENCES "Scrim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScrimSlot" ADD CONSTRAINT "ScrimSlot_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "ScrimRegistration"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SlotReservation" ADD CONSTRAINT "SlotReservation_scrimId_fkey" FOREIGN KEY ("scrimId") REFERENCES "Scrim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScrimRegistration" ADD CONSTRAINT "ScrimRegistration_scrimId_fkey" FOREIGN KEY ("scrimId") REFERENCES "Scrim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScrimRegistration" ADD CONSTRAINT "ScrimRegistration_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScrimBan" ADD CONSTRAINT "ScrimBan_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScoringPreset" ADD CONSTRAINT "ScoringPreset_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Tournament" ADD CONSTRAINT "Tournament_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Tournament" ADD CONSTRAINT "Tournament_scoringPresetId_fkey" FOREIGN KEY ("scoringPresetId") REFERENCES "ScoringPreset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentGroup" ADD CONSTRAINT "TournamentGroup_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentTeam" ADD CONSTRAINT "TournamentTeam_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentTeam" ADD CONSTRAINT "TournamentTeam_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "TournamentGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "TournamentGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchResult" ADD CONSTRAINT "MatchResult_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "TournamentMatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MatchResult" ADD CONSTRAINT "MatchResult_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "TournamentTeam"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PointsTable" ADD CONSTRAINT "PointsTable_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PointsTable" ADD CONSTRAINT "PointsTable_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PointsTable" ADD CONSTRAINT "PointsTable_scoringPresetId_fkey" FOREIGN KEY ("scoringPresetId") REFERENCES "ScoringPreset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PointsTableEntry" ADD CONSTRAINT "PointsTableEntry_pointsTableId_fkey" FOREIGN KEY ("pointsTableId") REFERENCES "PointsTable"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreenshotVerification" ADD CONSTRAINT "ScreenshotVerification_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdpDispatch" ADD CONSTRAINT "IdpDispatch_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RegistrationPanel" ADD CONSTRAINT "RegistrationPanel_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RegistrationPanelEntry" ADD CONSTRAINT "RegistrationPanelEntry_panelId_fkey" FOREIGN KEY ("panelId") REFERENCES "RegistrationPanel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Report" ADD CONSTRAINT "Report_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledJob" ADD CONSTRAINT "ScheduledJob_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

