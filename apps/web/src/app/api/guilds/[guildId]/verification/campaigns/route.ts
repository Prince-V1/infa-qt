import { NextRequest, NextResponse } from 'next/server';
import { prisma, type VerificationPlatform } from '@infa-qt/db';
import { CreateVerificationCampaignSchema } from '@infa-qt/shared';
import { withGuildAuth } from '@/lib/apiHandler';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const campaigns = await prisma.verificationCampaign.findMany({
      where: { guildId },
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { submissions: true } } },
    });
    return NextResponse.json({ campaigns });
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    const parsed = CreateVerificationCampaignSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') },
        { status: 400 }
      );
    }

    const campaign = await prisma.verificationCampaign.create({
      data: {
        guildId,
        name: parsed.data.name,
        platform: parsed.data.platform as VerificationPlatform,
        targetAccount: parsed.data.targetAccount,
        requirements: parsed.data.requirements,
        rewardRoleId: parsed.data.rewardRoleId,
        channelId: parsed.data.channelId,
        minConfidence: parsed.data.minConfidence,
        active: parsed.data.active,
        createdBy: session.user.id,
      },
    });
    await prisma.verificationLog.create({
      data: {
        guildId,
        campaignId: campaign.id,
        actorId: session.user.id,
        action: 'CAMPAIGN_CREATED',
        metadata: { name: campaign.name, platform: campaign.platform },
      },
    });
    return NextResponse.json({ campaign }, { status: 201 });
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const body = (await req.json()) as { id?: string; active?: boolean };
    if (!body.id || typeof body.active !== 'boolean') {
      return NextResponse.json({ error: 'Campaign id and active boolean are required.' }, { status: 400 });
    }
    const existing = await prisma.verificationCampaign.findFirst({ where: { id: body.id, guildId } });
    if (!existing) return NextResponse.json({ error: 'Campaign not found.' }, { status: 404 });
    const campaign = await prisma.verificationCampaign.update({
      where: { id: existing.id },
      data: { active: body.active },
    });
    return NextResponse.json({ campaign });
  });
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const id = req.nextUrl.searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'Campaign id required.' }, { status: 400 });
    await prisma.verificationCampaign.deleteMany({ where: { id, guildId } });
    return NextResponse.json({ ok: true });
  });
}
