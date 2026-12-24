import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { VerificationDecisionSchema } from '@infa-qt/shared';
import { withGuildAuth } from '@/lib/apiHandler';

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ guildId: string; submissionId: string }> }
) {
  const { guildId, submissionId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    const parsed = VerificationDecisionSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid review payload' }, { status: 400 });
    }

    const existing = await prisma.verificationSubmission.findFirst({
      where: { id: submissionId, guildId },
      include: { campaign: true },
    });
    if (!existing) return NextResponse.json({ error: 'Submission not found.' }, { status: 404 });

    let roleAssigned = existing.roleAssigned;
    let roleError: string | null = null;

    // Optional live Discord REST role assignment when DISCORD_TOKEN/DISCORD_BOT_TOKEN is configured
    const botToken = process.env.DISCORD_TOKEN || process.env.DISCORD_BOT_TOKEN;
    if (parsed.data.status === 'APPROVED' && botToken) {
      try {
        const res = await fetch(
          `https://discord.com/api/v10/guilds/${guildId}/members/${existing.userId}/roles/${existing.campaign.rewardRoleId}`,
          {
            method: 'PUT',
            headers: {
              Authorization: `Bot ${botToken}`,
              'X-Audit-Log-Reason': `INFA QT SS Verification approved by ${session.user.id}`,
            },
          }
        );
        if (res.ok) {
          roleAssigned = true;
        } else {
          roleError = `Discord API returned HTTP ${res.status} (check bot role hierarchy & Manage Roles perm).`;
        }
      } catch (err) {
        roleError = err instanceof Error ? err.message : 'Discord role assignment request failed.';
      }
    }

    const updated = await prisma.verificationSubmission.update({
      where: { id: existing.id },
      data: {
        status: parsed.data.status,
        reviewerId: session.user.id,
        reviewNote: parsed.data.reviewNote ?? null,
        reviewedAt: new Date(),
        roleAssigned,
        roleError,
      },
      include: { campaign: true },
    });

    await prisma.verificationLog.create({
      data: {
        guildId,
        submissionId: existing.id,
        campaignId: existing.campaignId,
        actorId: session.user.id,
        action: `REVIEW_${parsed.data.status}`,
        metadata: { reviewNote: parsed.data.reviewNote ?? null, roleAssigned, roleError },
      },
    });

    return NextResponse.json({ submission: updated });
  });
}
