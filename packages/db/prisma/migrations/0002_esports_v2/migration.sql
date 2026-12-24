-- AlterEnum
ALTER TYPE "ScrimStatus" ADD VALUE IF NOT EXISTS 'PAUSED';
ALTER TYPE "SlotStatus" ADD VALUE IF NOT EXISTS 'LOCKED';

-- CreateEnum
CREATE TYPE "VerificationPlatform" AS ENUM ('INSTAGRAM', 'YOUTUBE', 'CUSTOM');
CREATE TYPE "SocialVerificationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'MANUAL_REVIEW');
CREATE TYPE "SlotAuditAction" AS ENUM (
  'REGISTERED',
  'ALLOCATED',
  'ASSIGNED',
  'REMOVED',
  'MOVED',
  'SWAPPED',
  'LOCKED',
  'UNLOCKED',
  'RESERVED',
  'RESERVATION_RELEASED',
  'WAITLIST_ADDED',
  'WAITLIST_PROMOTED',
  'WAITLIST_REMOVED',
  'STATUS_CHANGED',
  'EXPORTED'
);

-- AlterTable GuildSettings
ALTER TABLE "GuildSettings"
  ADD COLUMN IF NOT EXISTS "announcementChannelId" TEXT,
  ADD COLUMN IF NOT EXISTS "verificationChannelId" TEXT,
  ADD COLUMN IF NOT EXISTS "autoRoleId" TEXT,
  ADD COLUMN IF NOT EXISTS "adminRoleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "enabledModules" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable Team
ALTER TABLE "Team"
  ADD COLUMN IF NOT EXISTS "logoUrl" TEXT;

-- AlterTable Scrim
ALTER TABLE "Scrim"
  ADD COLUMN IF NOT EXISTS "entryFee" TEXT;

-- AlterTable ScrimSlot
ALTER TABLE "ScrimSlot"
  ADD COLUMN IF NOT EXISTS "isLocked" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "lockedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "lockedAt" TIMESTAMP(3);

-- AlterTable Tournament
ALTER TABLE "Tournament"
  ADD COLUMN IF NOT EXISTS "description" TEXT,
  ADD COLUMN IF NOT EXISTS "prizePool" TEXT;

-- CreateTable ServerRole
CREATE TABLE "ServerRole" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" INTEGER NOT NULL DEFAULT 0,
    "position" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ServerRole_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ServerRole_guildId_roleId_key" ON "ServerRole"("guildId", "roleId");
CREATE INDEX "ServerRole_guildId_position_idx" ON "ServerRole"("guildId", "position");
ALTER TABLE "ServerRole" ADD CONSTRAINT "ServerRole_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable RolePermission
CREATE TABLE "RolePermission" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "permission" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RolePermission_guildId_roleId_permission_key" ON "RolePermission"("guildId", "roleId", "permission");
CREATE INDEX "RolePermission_guildId_roleId_idx" ON "RolePermission"("guildId", "roleId");
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable SlotWaitlist
CREATE TABLE "SlotWaitlist" (
    "id" TEXT NOT NULL,
    "scrimId" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "teamName" TEXT NOT NULL,
    "normalizedTeamName" TEXT NOT NULL,
    "iglDiscordId" TEXT NOT NULL,
    "roster" JSONB NOT NULL DEFAULT '[]',
    "position" INTEGER NOT NULL,
    "priority" BOOLEAN NOT NULL DEFAULT false,
    "notifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SlotWaitlist_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SlotWaitlist_scrimId_normalizedTeamName_key" ON "SlotWaitlist"("scrimId", "normalizedTeamName");
CREATE INDEX "SlotWaitlist_scrimId_priority_position_idx" ON "SlotWaitlist"("scrimId", "priority", "position");
ALTER TABLE "SlotWaitlist" ADD CONSTRAINT "SlotWaitlist_scrimId_fkey" FOREIGN KEY ("scrimId") REFERENCES "Scrim"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SlotWaitlist" ADD CONSTRAINT "SlotWaitlist_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable SlotAuditLog
CREATE TABLE "SlotAuditLog" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "scrimId" TEXT NOT NULL,
    "slotNumber" INTEGER,
    "action" "SlotAuditAction" NOT NULL,
    "actorId" TEXT NOT NULL,
    "teamName" TEXT,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SlotAuditLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SlotAuditLog_scrimId_createdAt_idx" ON "SlotAuditLog"("scrimId", "createdAt");
CREATE INDEX "SlotAuditLog_guildId_createdAt_idx" ON "SlotAuditLog"("guildId", "createdAt");
ALTER TABLE "SlotAuditLog" ADD CONSTRAINT "SlotAuditLog_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SlotAuditLog" ADD CONSTRAINT "SlotAuditLog_scrimId_fkey" FOREIGN KEY ("scrimId") REFERENCES "Scrim"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable VerificationCampaign
CREATE TABLE "VerificationCampaign" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "platform" "VerificationPlatform" NOT NULL,
    "targetAccount" TEXT NOT NULL,
    "requirements" TEXT,
    "rewardRoleId" TEXT NOT NULL,
    "channelId" TEXT,
    "minConfidence" DOUBLE PRECISION NOT NULL DEFAULT 60,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "VerificationCampaign_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "VerificationCampaign_guildId_active_idx" ON "VerificationCampaign"("guildId", "active");
ALTER TABLE "VerificationCampaign" ADD CONSTRAINT "VerificationCampaign_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable VerificationSubmission
CREATE TABLE "VerificationSubmission" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "imageSha256" TEXT NOT NULL,
    "perceptualHash" TEXT NOT NULL,
    "ocrText" TEXT,
    "aiAnalysis" JSONB,
    "checks" JSONB NOT NULL,
    "suspiciousScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "similarityMatchId" TEXT,
    "similarityDistance" INTEGER,
    "status" "SocialVerificationStatus" NOT NULL DEFAULT 'PENDING',
    "reviewerId" TEXT,
    "reviewNote" TEXT,
    "roleAssigned" BOOLEAN NOT NULL DEFAULT false,
    "roleError" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "VerificationSubmission_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "VerificationSubmission_guildId_status_idx" ON "VerificationSubmission"("guildId", "status");
CREATE INDEX "VerificationSubmission_campaignId_userId_idx" ON "VerificationSubmission"("campaignId", "userId");
CREATE INDEX "VerificationSubmission_guildId_imageSha256_idx" ON "VerificationSubmission"("guildId", "imageSha256");
CREATE INDEX "VerificationSubmission_guildId_perceptualHash_idx" ON "VerificationSubmission"("guildId", "perceptualHash");
ALTER TABLE "VerificationSubmission" ADD CONSTRAINT "VerificationSubmission_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VerificationSubmission" ADD CONSTRAINT "VerificationSubmission_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "VerificationCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable VerificationLog
CREATE TABLE "VerificationLog" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "submissionId" TEXT,
    "campaignId" TEXT,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VerificationLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "VerificationLog_guildId_createdAt_idx" ON "VerificationLog"("guildId", "createdAt");
ALTER TABLE "VerificationLog" ADD CONSTRAINT "VerificationLog_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VerificationLog" ADD CONSTRAINT "VerificationLog_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "VerificationSubmission"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "VerificationLog" ADD CONSTRAINT "VerificationLog_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "VerificationCampaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;
