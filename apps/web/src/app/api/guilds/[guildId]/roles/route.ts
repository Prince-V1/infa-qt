import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { z } from 'zod';
import { withGuildAuth } from '@/lib/apiHandler';

const UpsertRoleSchema = z.object({
  roleId: z.string().regex(/^\d{17,20}$/, 'Must be a valid Discord Role ID (17-20 digits)'),
  name: z.string().trim().min(1).max(80),
  color: z.number().int().min(0).max(0xffffff).default(0),
  position: z.number().int().min(0).max(1000).default(0),
});

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const roles = await prisma.serverRole.findMany({
      where: { guildId },
      orderBy: { position: 'desc' },
    });
    return NextResponse.json({ roles });
  });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async () => {
    const parsed = UpsertRoleSchema.safeParse(await req.json());
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid role' }, { status: 400 });
    }
    const role = await prisma.serverRole.upsert({
      where: { guildId_roleId: { guildId, roleId: parsed.data.roleId } },
      update: { name: parsed.data.name, color: parsed.data.color, position: parsed.data.position },
      create: { guildId, ...parsed.data },
    });
    return NextResponse.json({ role }, { status: 201 });
  });
}
