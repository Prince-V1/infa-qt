import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureGuildInitialized } from '@infa-qt/db';
import { createTestDatabase, type TestDbContext } from '@infa-qt/db/test-harness';
import { PERMISSION_DENIED_MESSAGE } from '@infa-qt/shared';
import sharp from 'sharp';
import { AuditService } from '../src/services/AuditService.js';
import { ScrimService } from '../src/services/ScrimService.js';
import { SlotManagerService } from '../src/services/SlotManagerService.js';
import {
  SocialVerificationService,
  type SocialOcrExtractor,
} from '../src/services/SocialVerificationService.js';
import { PermissionService } from '../src/permissions/PermissionService.js';
import { buildAllCommands } from '../src/commands/registry.js';

describe('Phase 6 — RBAC v2, Advanced Slot Manager & Social SS Verification', () => {
  let ctx: TestDbContext;
  let scrims: ScrimService;
  let slotManager: SlotManagerService;
  let permissions: PermissionService;
  const guildId = '600000000000000001';
  const ownerId = '600000000000000099';
  const adminId = '600000000000000002';
  const userId = '600000000000000003';
  const scrimRoleId = '700000000000000011';
  const verifyRoleId = '700000000000000012';
  const rewardRoleId = '700000000000000099';

  beforeAll(async () => {
    ctx = await createTestDatabase();
    await ensureGuildInitialized(ctx.prisma, guildId, 'INFA QT Esports');
    const audit = new AuditService(ctx.prisma);
    scrims = new ScrimService(ctx.prisma, audit);
    slotManager = new SlotManagerService(ctx.prisma);
    permissions = new PermissionService(ctx.prisma, new Set([ownerId]));
  });

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it('enforces OWNER_ID override, granular RolePermission templates, and exact denial message', async () => {
    // Owner always allowed even with zero roles
    expect(
      await permissions.canPerform({ guildId, userId: ownerId, roleIds: [] }, 'PERMISSIONS_MANAGE')
    ).toBe(true);

    // Ordinary member denied with exact requested message
    await expect(
      permissions.assertCanPerform({ guildId, userId, roleIds: [] }, 'SLOT_MANAGE')
    ).rejects.toThrow(PERMISSION_DENIED_MESSAGE);

    // Apply SCRIM_MANAGER template strictly by Discord Role ID
    await permissions.applyRoleTemplate(guildId, scrimRoleId, 'SCRIM_MANAGER', ownerId);
    expect(
      await permissions.canPerform({ guildId, userId, roleIds: [scrimRoleId] }, 'SLOT_MANAGE')
    ).toBe(true);
    expect(
      await permissions.canPerform({ guildId, userId, roleIds: [scrimRoleId] }, 'SS_VERIFY_REVIEW')
    ).toBe(false);

    // Apply VERIFICATION_MANAGER template to separate role
    await permissions.applyRoleTemplate(guildId, verifyRoleId, 'VERIFICATION_MANAGER', ownerId);
    expect(
      await permissions.canPerform({ guildId, userId, roleIds: [verifyRoleId] }, 'SS_VERIFY_REVIEW')
    ).toBe(true);
  });

  it('supports slot locking, swapping, expiring reservations, waitlist auto-promote, PAUSED status, and CSV/XLSX/PNG exports', async () => {
    const scrim = await scrims.createScrim({
      guildId,
      name: 'BGMI Night Scrims 16',
      maxSlots: 16,
      reservedSlotsCount: 1,
      scheduledAt: new Date(Date.now() + 3 * 3600_000),
      regClosesAt: new Date(Date.now() + 2 * 3600_000),
      registrationChannelId: '800000000000000001',
      slotlistChannelId: '800000000000000002',
      createdBy: adminId,
    });

    // Assign two teams
    await slotManager.assignTeam({
      guildId,
      scrimId: scrim.id,
      slotNumber: 2,
      teamName: 'Team Alpha',
      iglDiscordId: '900000000000000001',
      actorId: adminId,
    });
    await slotManager.assignTeam({
      guildId,
      scrimId: scrim.id,
      slotNumber: 3,
      teamName: 'Team Bravo',
      iglDiscordId: '900000000000000002',
      actorId: adminId,
    });

    // Prevent duplicate team assignment
    await expect(
      slotManager.assignTeam({
        guildId,
        scrimId: scrim.id,
        slotNumber: 4,
        teamName: 'team alpha',
        iglDiscordId: '900000000000000003',
        actorId: adminId,
      })
    ).rejects.toThrow(/already registered/i);

    // Swap slots 2 <-> 3
    await slotManager.swapSlots({ guildId, scrimId: scrim.id, slotA: 2, slotB: 3, actorId: adminId });
    const afterSwap = await slotManager.getSlotView(guildId, scrim.id);
    expect(afterSwap.slots.find((s) => s.slotNumber === 2)?.registration?.teamName).toBe('Team Bravo');
    expect(afterSwap.slots.find((s) => s.slotNumber === 3)?.registration?.teamName).toBe('Team Alpha');

    // Lock slot 2 and confirm swap/remove are blocked
    await slotManager.lockSlot({ guildId, scrimId: scrim.id, slotNumber: 2, locked: true, actorId: adminId });
    await expect(
      slotManager.removeTeam({ guildId, scrimId: scrim.id, slotNumber: 2, actorId: adminId })
    ).rejects.toThrow(/locked/i);
    await slotManager.lockSlot({ guildId, scrimId: scrim.id, slotNumber: 2, locked: false, actorId: adminId });

    // Add waitlist team & remove slot 3 -> auto-promotes Waitlist team into slot 3!
    await slotManager.addToWaitlist({
      guildId,
      scrimId: scrim.id,
      teamName: 'Team Charlie',
      iglDiscordId: '900000000000000004',
      priority: true,
      actorId: adminId,
    });
    const removed = await slotManager.removeTeam({
      guildId,
      scrimId: scrim.id,
      slotNumber: 3,
      actorId: adminId,
      autoPromote: true,
    });
    expect(removed.promotedTeam).toBe('Team Charlie');

    // Reserve slot 5 with past expiration -> auto-released
    await slotManager.reserveSlot({
      guildId,
      scrimId: scrim.id,
      slotNumber: 5,
      label: 'VIP Invited',
      expiresInMinutes: 1,
      actorId: adminId,
    });
    await ctx.prisma.slotReservation.updateMany({
      where: { scrimId: scrim.id, slotNumber: 5 },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const released = await slotManager.releaseExpiredReservations(scrim.id);
    expect(released).toBe(1);

    // Pause status
    await slotManager.setStatus({ guildId, scrimId: scrim.id, status: 'PAUSED', actorId: adminId });
    const pausedView = await slotManager.getSlotView(guildId, scrim.id);
    expect(pausedView.scrim.status).toBe('PAUSED');
    expect(pausedView.auditLogs.length).toBeGreaterThanOrEqual(6);

    // Exports: CSV, Excel (.xlsx), PNG image
    const csv = await slotManager.exportCsv(guildId, scrim.id);
    expect(csv).toContain('Team Bravo');
    expect(csv).toContain('Team Charlie');

    const xlsx = await slotManager.exportXlsx(guildId, scrim.id);
    expect(xlsx.length).toBeGreaterThan(1000);

    const png = await slotManager.exportPng(guildId, scrim.id);
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });

  it('processes social SS verification with SHA-256 duplicates, perceptual dHash similarity, and decisions', async () => {
    const fakeExtractor: SocialOcrExtractor = {
      async extractText() {
        return {
          text: 'Instagram @infaqt_esports Following 1,240 followers Posts Message',
          confidence: 92,
        };
      },
    };
    const svc = new SocialVerificationService(ctx.prisma, { extractor: fakeExtractor });

    const campaign = await svc.createCampaign(guildId, adminId, {
      name: 'Follow INFA QT IG',
      platform: 'INSTAGRAM',
      targetAccount: '@infaqt_esports',
      rewardRoleId,
    });

    // Generate distinct valid PNG buffer
    const imgA = await sharp({
      create: { width: 320, height: 180, channels: 3, background: { r: 20, g: 120, b: 80 } },
    })
      .png()
      .toBuffer();

    // First valid submission -> APPROVED
    const first = await svc.submitScreenshot({
      guildId,
      campaignId: campaign.id,
      userId: '910000000000000001',
      imageUrl: 'https://example.com/ss1.png',
      imageBuffer: imgA,
    });
    expect(first.evaluation.decision).toBe('APPROVED');

    // Exact duplicate SHA-256 -> REJECTED
    const dup = await svc.submitScreenshot({
      guildId,
      campaignId: campaign.id,
      userId: '910000000000000002',
      imageUrl: 'https://example.com/ss1-copy.png',
      imageBuffer: imgA,
    });
    expect(dup.evaluation.decision).toBe('REJECTED');
    expect(dup.evaluation.checks.exactDuplicate).toBe(true);

    // Slightly re-encoded visually identical image -> near-duplicate dHash -> MANUAL_REVIEW
    const imgANear = await sharp(imgA).jpeg({ quality: 82 }).toBuffer();
    const near = await svc.submitScreenshot({
      guildId,
      campaignId: campaign.id,
      userId: '910000000000000003',
      imageUrl: 'https://example.com/ss1-reencoded.jpg',
      imageBuffer: imgANear,
    });
    expect(near.evaluation.checks.nearDuplicate).toBe(true);
    expect(near.evaluation.decision).toBe('MANUAL_REVIEW');

    // Moderator manually approves near-duplicate submission
    const reviewed = await svc.reviewSubmission({
      guildId,
      submissionId: near.submission.id,
      status: 'APPROVED',
      reviewerId: adminId,
      reviewNote: 'Verified manually by staff.',
      roleAssigned: true,
    });
    expect(reviewed.status).toBe('APPROVED');
    expect(reviewed.roleAssigned).toBe(true);
  });

  it('registers all newly requested slash commands without duplicates', () => {
    const names = buildAllCommands().map((c) => c.data.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        'help',
        'botinfo',
        'serverinfo',
        'profile',
        'team',
        'scrim',
        'tournament',
        'slot',
        'verify',
        'verification-status',
        'verification-setup',
        'config',
        'setrole',
        'setchannel',
        'permissions',
      ])
    );
  });
});
