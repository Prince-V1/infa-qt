import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { buildSlotListSvg, formatSlotCsv, type SlotExportRow } from '@infa-qt/shared';
import ExcelJS from 'exceljs';
import sharp from 'sharp';
import { withGuildAuth } from '@/lib/apiHandler';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ guildId: string; scrimId: string }> }
) {
  const { guildId, scrimId } = await context.params;
  const format = (req.nextUrl.searchParams.get('format') ?? 'csv').toLowerCase();

  return withGuildAuth(guildId, async ({ session }) => {
    const scrim = await prisma.scrim.findFirst({
      where: { id: scrimId, guildId },
      include: {
        slots: { orderBy: { slotNumber: 'asc' }, include: { registration: true } },
        waitlist: { orderBy: [{ priority: 'desc' }, { position: 'asc' }, { createdAt: 'asc' }] },
      },
    });
    if (!scrim) return NextResponse.json({ error: 'Event not found.' }, { status: 404 });

    const rows: SlotExportRow[] = scrim.slots.map((s) => {
      const rosterArr = Array.isArray(s.registration?.roster)
        ? (s.registration.roster as Array<{ ign?: string }>)
        : [];
      return {
        slotNumber: s.slotNumber,
        status: s.isLocked && !s.registration ? 'LOCKED' : s.status,
        teamName: s.registration?.teamName ?? '',
        iglDiscordId: s.registration?.iglDiscordId ?? '',
        reservedLabel: s.reservedLabel ?? '',
        isLocked: s.isLocked,
        players: rosterArr.map((p) => p.ign ?? '').filter(Boolean).join(', '),
      };
    });

    await prisma.slotAuditLog.create({
      data: { guildId, scrimId, action: 'EXPORTED', actorId: session.user.id, details: { format } },
    });

    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      wb.creator = 'INFA QT';
      const ws = wb.addWorksheet('Slots');
      ws.columns = [
        { header: 'Slot', key: 'slot', width: 8 },
        { header: 'Status', key: 'status', width: 14 },
        { header: 'Team Name', key: 'teamName', width: 28 },
        { header: 'IGL Discord ID', key: 'iglDiscordId', width: 22 },
        { header: 'Locked', key: 'locked', width: 10 },
        { header: 'Reserved Label', key: 'reservedLabel', width: 22 },
        { header: 'Roster', key: 'players', width: 40 },
      ];
      ws.getRow(1).font = { bold: true };
      for (const r of rows) {
        ws.addRow({
          slot: String(r.slotNumber).padStart(2, '0'),
          status: r.status,
          teamName: r.teamName || (r.status === 'RESERVED' ? r.reservedLabel : 'AVAILABLE'),
          iglDiscordId: r.iglDiscordId,
          locked: r.isLocked ? 'YES' : 'NO',
          reservedLabel: r.reservedLabel,
          players: r.players,
        });
      }
      const buf = Buffer.from(await wb.xlsx.writeBuffer());
      return new NextResponse(buf, {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="infa-qt-slots-${scrimId}.xlsx"`,
        },
      });
    }

    if (format === 'png') {
      const svg = buildSlotListSvg({
        title: scrim.name,
        subtitle: `${scrim.scheduledAt.toISOString().slice(0, 16).replace('T', ' ')} UTC • ${scrim.timezone}`,
        status: scrim.status,
        stats: {
          total: rows.length,
          confirmed: scrim.slots.filter((s) => s.status === 'CONFIRMED').length,
          reserved: scrim.slots.filter((s) => s.status === 'RESERVED').length,
          available: scrim.slots.filter((s) => s.status === 'AVAILABLE' && !s.isLocked).length,
          waitlisted: scrim.waitlist.length,
        },
        rows,
      });
      const png = await sharp(Buffer.from(svg)).png().toBuffer();
      return new NextResponse(new Uint8Array(png), {
        headers: {
          'Content-Type': 'image/png',
          'Content-Disposition': `attachment; filename="infa-qt-slots-${scrimId}.png"`,
        },
      });
    }

    const csv = formatSlotCsv(
      `${scrim.name} (${scrim.status})`,
      rows,
      scrim.waitlist.map((w, i) => ({ position: i + 1, teamName: w.teamName, iglDiscordId: w.iglDiscordId }))
    );
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="infa-qt-slots-${scrimId}.csv"`,
      },
    });
  });
}
