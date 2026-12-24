import { NextRequest, NextResponse } from 'next/server';
import { prisma, type Prisma } from '@infa-qt/db';
import { z } from 'zod';
import { withGuildAuth } from '@/lib/apiHandler';

const UpdateSettingsSchema = z.object({
  prefix: z.string().trim().min(1).max(5).optional(),
  timezone: z.string().trim().min(2).max(50).optional(),
  automodEnabled: z.boolean().optional(),
  modLogChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  scrimLogChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  idpLogChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  reportChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  welcomeChannelId: z.string().regex(/^\d{17,20}$/).nullable().optional(),
  welcomeMessage: z.string().trim().max(500).nullable().optional(),
  defaultScoringPresetId: z.string().trim().max(50).nullable().optional(),
  automodConfig: z
    .object({
      antiInvite: z.boolean(),
      maxMentions: z.number().int().min(0).max(50),
      blockedWords: z.array(z.string()),
      exemptRoleIds: z.array(z.string()),
    })
    .optional(),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const guild = await prisma.guild.findUnique({
      where: { id: guildId },
      include: { settings: true },
    });
    return NextResponse.json({ guild });
  });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    const body = await req.json();
    const parsed = UpdateSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') },
        { status: 400 }
      );
    }

    const input = parsed.data;
    if (input.timezone) {
      try {
        Intl.DateTimeFormat(undefined, { timeZone: input.timezone });
      } catch {
        return NextResponse.json({ error: 'Invalid IANA timezone.' }, { status: 400 });
      }
    }

    await prisma.$transaction(async (tx) => {
      if (input.prefix !== undefined || input.timezone !== undefined) {
        await tx.guild.update({
          where: { id: guildId },
          data: {
            ...(input.prefix !== undefined ? { prefix: input.prefix } : {}),
            ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
          },
        });
      }

      await tx.guildSettings.upsert({
        where: { guildId },
        create: {
          guildId,
          automodEnabled: input.automodEnabled ?? false,
          modLogChannelId: input.modLogChannelId ?? undefined,
          scrimLogChannelId: input.scrimLogChannelId ?? undefined,
          idpLogChannelId: input.idpLogChannelId ?? undefined,
          reportChannelId: input.reportChannelId ?? undefined,
          welcomeChannelId: input.welcomeChannelId ?? undefined,
          welcomeMessage: input.welcomeMessage ?? undefined,
          defaultScoringPresetId: input.defaultScoringPresetId ?? undefined,
          ...(input.automodConfig
            ? { automodConfig: input.automodConfig as unknown as Prisma.InputJsonValue }
            : {}),
        },
        update: {
          ...(input.automodEnabled !== undefined ? { automodEnabled: input.automodEnabled } : {}),
          ...(input.modLogChannelId !== undefined ? { modLogChannelId: input.modLogChannelId } : {}),
          ...(input.scrimLogChannelId !== undefined
            ? { scrimLogChannelId: input.scrimLogChannelId }
            : {}),
          ...(input.idpLogChannelId !== undefined ? { idpLogChannelId: input.idpLogChannelId } : {}),
          ...(input.reportChannelId !== undefined ? { reportChannelId: input.reportChannelId } : {}),
          ...(input.welcomeChannelId !== undefined
            ? { welcomeChannelId: input.welcomeChannelId }
            : {}),
          ...(input.welcomeMessage !== undefined ? { welcomeMessage: input.welcomeMessage } : {}),
          ...(input.defaultScoringPresetId !== undefined
            ? { defaultScoringPresetId: input.defaultScoringPresetId }
            : {}),
          ...(input.automodConfig
            ? { automodConfig: input.automodConfig as unknown as Prisma.InputJsonValue }
            : {}),
        },
      });

      await tx.auditLog.create({
        data: {
          guildId,
          actorId: session.user.id,
          action: 'DASHBOARD_SETTINGS_UPDATED',
          module: 'settings',
          targetId: guildId,
        },
      });
    });

    const guild = await prisma.guild.findUnique({
      where: { id: guildId },
      include: { settings: true },
    });
    return NextResponse.json({ guild });
  });
}
