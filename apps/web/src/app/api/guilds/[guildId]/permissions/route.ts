import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import {
  PERMISSION_ACTIONS,
  PERMISSION_DESCRIPTIONS,
  ROLE_TEMPLATES,
  RolePermissionUpdateSchema,
  type PermissionAction,
} from '@infa-qt/shared';
import { withGuildAuth } from '@/lib/apiHandler';
import { checkApiRateLimit } from '@/lib/rateLimit';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async ({ role }) => {
    const [roles, grants, settings] = await Promise.all([
      prisma.serverRole.findMany({ where: { guildId }, orderBy: { position: 'desc' } }),
      prisma.rolePermission.findMany({ where: { guildId }, orderBy: { createdAt: 'asc' } }),
      prisma.guildSettings.findUnique({ where: { guildId } }),
    ]);

    const rolePermissions: Record<string, string[]> = {};
    for (const g of grants) {
      if (!rolePermissions[g.roleId]) rolePermissions[g.roleId] = [];
      rolePermissions[g.roleId]!.push(g.permission);
    }

    return NextResponse.json({
      callerRole: role,
      roles,
      rolePermissions,
      adminRoleIds: settings?.adminRoleIds ?? [],
      managerRoleIds: settings?.managerRoleIds ?? [],
      moderatorRoleIds: settings?.moderatorRoleIds ?? [],
      availablePermissions: PERMISSION_ACTIONS.map((key) => ({
        key,
        ...PERMISSION_DESCRIPTIONS[key],
      })),
      templates: ROLE_TEMPLATES,
    });
  });
}

export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    if (!checkApiRateLimit(`perms:${session.user.id}`, 30, 60_000)) {
      return NextResponse.json({ error: 'Rate limit exceeded. Try again shortly.' }, { status: 429 });
    }

    const body = (await req.json()) as { roleId?: string; permissions?: string[]; templateKey?: string };

    let targetRoleId = body.roleId;
    let targetPerms: PermissionAction[] = [];

    if (body.templateKey) {
      const tpl = ROLE_TEMPLATES[body.templateKey];
      if (!tpl) {
        return NextResponse.json({ error: 'Invalid role template.' }, { status: 400 });
      }
      if (!targetRoleId || !/^\d{17,20}$/.test(targetRoleId)) {
        return NextResponse.json({ error: 'A valid Discord Role ID (17-20 digits) is required.' }, { status: 400 });
      }
      targetPerms = tpl.permissions;
    } else {
      const parsed = RolePermissionUpdateSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' }, { status: 400 });
      }
      targetRoleId = parsed.data.roleId;
      targetPerms = Array.from(new Set(parsed.data.permissions));
    }

    await prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { guildId, roleId: targetRoleId! } });
      if (targetPerms.length > 0) {
        await tx.rolePermission.createMany({
          data: targetPerms.map((permission) => ({
            guildId,
            roleId: targetRoleId!,
            permission,
            grantedBy: session.user.id,
          })),
        });
      }
      await tx.auditLog.create({
        data: {
          guildId,
          actorId: session.user.id,
          action: 'ROLE_PERMISSIONS_UPDATED',
          module: 'permissions',
          targetId: targetRoleId!,
          metadata: { permissions: targetPerms, templateKey: body.templateKey ?? null },
        },
      });
    });

    return NextResponse.json({ roleId: targetRoleId, permissions: targetPerms });
  });
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ guildId: string }> }
) {
  const { guildId } = await context.params;
  return withGuildAuth(guildId, async ({ session }) => {
    const roleId = req.nextUrl.searchParams.get('roleId');
    if (!roleId || !/^\d{17,20}$/.test(roleId)) {
      return NextResponse.json({ error: 'Valid roleId query param required.' }, { status: 400 });
    }
    await prisma.$transaction([
      prisma.rolePermission.deleteMany({ where: { guildId, roleId } }),
      prisma.auditLog.create({
        data: {
          guildId,
          actorId: session.user.id,
          action: 'ROLE_PERMISSIONS_CLEARED',
          module: 'permissions',
          targetId: roleId,
        },
      }),
    ]);
    return NextResponse.json({ ok: true });
  });
}
