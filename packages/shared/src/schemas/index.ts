import { z } from 'zod';
import { PERMISSION_ACTIONS } from '../constants/permissions.js';

export const DiscordSnowflakeSchema = z
  .string()
  .regex(/^\d{17,20}$/, 'Must be a valid Discord Snowflake ID (17-20 digits)');

export const TeamNameSchema = z
  .string()
  .trim()
  .min(2, 'Team name must be at least 2 characters')
  .max(40, 'Team name cannot exceed 40 characters')
  .regex(/^[a-zA-Z0-9\s._\-|[\]]+$/, 'Team name contains unsupported characters');

export const PlayerRosterSchema = z
  .array(
    z.object({
      ign: z.string().trim().min(2).max(32),
      discordId: DiscordSnowflakeSchema.optional(),
      inGameId: z.string().trim().min(4).max(20).optional(),
    })
  )
  .min(1, 'At least 1 player is required')
  .max(6, 'Roster cannot exceed 6 players');

export const CreateScrimInputSchema = z.object({
  guildId: DiscordSnowflakeSchema,
  configId: z.string().min(1).optional(),
  name: z.string().trim().min(3).max(80),
  timezone: z.string().trim().min(2).max(50).default('Asia/Kolkata'),
  scheduledAt: z.coerce.date(),
  regOpensAt: z.coerce.date().optional(),
  regClosesAt: z.coerce.date(),
  maxSlots: z.number().int().min(2).max(100),
  reservedSlotsCount: z.number().int().min(0).max(50).default(0),
  minPlayersPerTeam: z.number().int().min(1).max(6).default(4),
  maxPlayersPerTeam: z.number().int().min(1).max(6).default(5),
  requiredRoleId: DiscordSnowflakeSchema.optional(),
  requiredRoleIds: z.array(DiscordSnowflakeSchema).default([]),
  registrationChannelId: DiscordSnowflakeSchema,
  slotlistChannelId: DiscordSnowflakeSchema,
  matchInfo: z.string().trim().max(1000).optional(),
  entryFee: z.string().trim().max(100).optional(),
  createdBy: DiscordSnowflakeSchema,
});

export const ScoringRulesSchema = z.object({
  name: z.string().trim().min(2).max(60),
  finishPointValue: z.number().min(0).max(20),
  placementPoints: z.record(z.coerce.number().int().min(1).max(100), z.number().min(0).max(100)),
  tieBreakers: z
    .array(
      z.enum([
        'TOTAL_POINTS',
        'WWCD',
        'PLACEMENT_POINTS',
        'FINISH_POINTS',
        'BEST_MATCH_POINTS',
        'LATEST_MATCH_PLACEMENT',
      ])
    )
    .min(1),
});

export const CreateTournamentInputSchema = z.object({
  guildId: DiscordSnowflakeSchema,
  name: z.string().trim().min(3).max(100),
  description: z.string().trim().max(1000).optional(),
  prizePool: z.string().trim().max(100).optional(),
  maxTeams: z.number().int().min(2).max(512),
  groupCount: z.number().int().min(1).max(32).default(1),
  regClosesAt: z.coerce.date().optional(),
  announcementChannelId: DiscordSnowflakeSchema.optional(),
  scoringRules: ScoringRulesSchema.optional(),
  createdBy: DiscordSnowflakeSchema,
});

export const PermissionActionSchema = z.enum(PERMISSION_ACTIONS);

export const RolePermissionUpdateSchema = z.object({
  roleId: DiscordSnowflakeSchema,
  permissions: z.array(PermissionActionSchema),
});

export const CreateVerificationCampaignSchema = z.object({
  name: z.string().trim().min(2).max(80),
  platform: z.enum(['INSTAGRAM', 'YOUTUBE', 'CUSTOM']),
  targetAccount: z.string().trim().min(1).max(120),
  requirements: z.string().trim().max(500).optional(),
  rewardRoleId: DiscordSnowflakeSchema,
  channelId: DiscordSnowflakeSchema.optional(),
  minConfidence: z.number().min(0).max(100).default(60),
  active: z.boolean().default(true),
});

export const VerificationDecisionSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED']),
  reviewNote: z.string().trim().max(500).optional(),
});

export const SlotActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ASSIGN'),
    slotNumber: z.number().int().min(1).max(100),
    teamName: TeamNameSchema,
    iglDiscordId: DiscordSnowflakeSchema,
    roster: z.array(z.object({ ign: z.string().trim().min(1).max(32) })).optional(),
  }),
  z.object({
    type: z.literal('REMOVE'),
    slotNumber: z.number().int().min(1).max(100),
    autoPromote: z.boolean().default(true),
  }),
  z.object({
    type: z.literal('MOVE'),
    fromSlot: z.number().int().min(1).max(100),
    toSlot: z.number().int().min(1).max(100),
  }),
  z.object({
    type: z.literal('SWAP'),
    slotA: z.number().int().min(1).max(100),
    slotB: z.number().int().min(1).max(100),
  }),
  z.object({
    type: z.literal('LOCK'),
    slotNumber: z.number().int().min(1).max(100),
  }),
  z.object({
    type: z.literal('UNLOCK'),
    slotNumber: z.number().int().min(1).max(100),
  }),
  z.object({
    type: z.literal('RESERVE'),
    slotNumber: z.number().int().min(1).max(100),
    label: z.string().trim().min(1).max(60),
    reservedForDiscordId: DiscordSnowflakeSchema.optional(),
    expiresInMinutes: z.number().int().min(1).max(10080).optional(),
  }),
  z.object({
    type: z.literal('RELEASE'),
    slotNumber: z.number().int().min(1).max(100),
  }),
  z.object({
    type: z.literal('STATUS'),
    status: z.enum(['OPEN', 'PAUSED', 'CLOSED', 'DRAFT', 'COMPLETED', 'CANCELLED']),
  }),
  z.object({
    type: z.literal('WAITLIST_ADD'),
    teamName: TeamNameSchema,
    iglDiscordId: DiscordSnowflakeSchema,
    priority: z.boolean().default(false),
    roster: z.array(z.object({ ign: z.string().trim().min(1).max(32) })).optional(),
  }),
  z.object({
    type: z.literal('WAITLIST_PROMOTE'),
    waitlistId: z.string().min(1),
    slotNumber: z.number().int().min(1).max(100).optional(),
  }),
  z.object({
    type: z.literal('WAITLIST_REMOVE'),
    waitlistId: z.string().min(1),
  }),
  z.object({
    type: z.literal('UPDATE_TEAM'),
    slotNumber: z.number().int().min(1).max(100),
    teamName: TeamNameSchema,
    iglDiscordId: DiscordSnowflakeSchema.optional(),
  }),
]);
