import { NextRequest, NextResponse } from 'next/server';
import { prisma, type Prisma } from '@infa-qt/db';
import { z } from 'zod';
import { withGuildAuth } from '@/lib/apiHandler';

const DashboardCreateScrimSchema = z.object({
  name: z.string().trim().min(3).max(80),
  scheduledAt: z.coerce.date(),
  regClosesAt: z.coerce.date(),
  maxSlots: z.coerce.number().int().min(2).max(100),
  reservedSlotsCount: z.coerce.number().int().min(0).max(50).default(0),
  registrationChannelId: z.string().regex(/^\d{17,20}$/),
  slotlistChannelId: z.string().regex(/^\d{17,20}$/),
  matchInfo: z.string().trim().max(1000).optional(),
  timezone: z.string().trim().min(2).max(50).default('Asia/Kolkata'),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const scrims = await prisma.scrim.findMany({
      where: { guildId },
      orderBy: { scheduledAt: 'desc' },
      include: {
        slots: {
          orderBy: { slotNumber: 'asc' },
          include: {
            registration: {
              select: { id: true, teamName: true, iglDiscordId: true, status: true },
            },
          },
        },
        _count: {
          select: {
            registrations: { where: { status: 'CONFIRMED' } },
          },
        },
      },
    });
    return NextResponse.json({ scrims });
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    const body = await req.json();
    const parsed = DashboardCreateScrimSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') },
        { status: 400 }
      );
    }

    const input = parsed.data;
    if (input.reservedSlotsCount >= input.maxSlots) {
      return NextResponse.json(
        { error: 'Reserved slots must be strictly less than max slots.' },
        { status: 400 }
      );
    }
    if (input.regClosesAt > input.scheduledAt) {
      return NextResponse.json(
        { error: 'Registration close time cannot be after scheduled match time.' },
        { status: 400 }
      );
    }

    const created = await prisma.$transaction(async (tx) => {
      const scrim = await tx.scrim.create({
        data: {
          guildId,
          name: input.name,
          timezone: input.timezone,
          scheduledAt: input.scheduledAt,
          regOpensAt: new Date(),
          regClosesAt: input.regClosesAt,
          maxSlots: input.maxSlots,
          reservedSlotsCount: input.reservedSlotsCount,
          registrationChannelId: input.registrationChannelId,
          slotlistChannelId: input.slotlistChannelId,
          matchInfo: input.matchInfo,
          status: 'OPEN',
          createdBy: session.user.id,
        },
      });

      const slots: Prisma.ScrimSlotCreateManyInput[] = [];
      for (let i = 1; i <= input.maxSlots; i++) {
        const isReserved = i <= input.reservedSlotsCount;
        slots.push({
          scrimId: scrim.id,
          slotNumber: i,
          status: isReserved ? 'RESERVED' : 'AVAILABLE',
          isReserved,
          reservedLabel: isReserved ? 'Reserved Slot' : null,
        });
      }
      await tx.scrimSlot.createMany({ data: slots });

      await tx.scheduledJob.create({
        data: {
          guildId,
          jobType: 'SCRIM_CLOSE',
          targetId: scrim.id,
          runAt: input.regClosesAt,
        },
      });

      await tx.auditLog.create({
        data: {
          guildId,
          actorId: session.user.id,
          action: 'DASHBOARD_SCRIM_CREATED',
          module: 'scrims',
          targetId: scrim.id,
          metadata: { name: scrim.name, maxSlots: scrim.maxSlots },
        },
      });

      return scrim;
    });

    return NextResponse.json({ scrim: created }, { status: 201 });
  });
}
