export interface SlotExportRow {
  slotNumber: number;
  status: string;
  teamName: string;
  iglDiscordId: string;
  reservedLabel: string;
  isLocked: boolean;
  players: string;
}

export function formatSlotCsv(title: string, rows: SlotExportRow[], waitlist: Array<{ position: number; teamName: string; iglDiscordId: string }> = []): string {
  const escape = (val: string | number | boolean): string => {
    const str = String(val ?? '');
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines: string[] = [
    `# ${title}`,
    ['Slot', 'Status', 'Team Name', 'IGL Discord ID', 'Locked', 'Reserved Label', 'Roster'].join(','),
  ];

  for (const row of rows) {
    lines.push(
      [
        String(row.slotNumber).padStart(2, '0'),
        escape(row.status),
        escape(row.teamName),
        escape(row.iglDiscordId),
        row.isLocked ? 'YES' : 'NO',
        escape(row.reservedLabel),
        escape(row.players),
      ].join(',')
    );
  }

  if (waitlist.length > 0) {
    lines.push('');
    lines.push('WAITLIST');
    lines.push(['Position', 'Team Name', 'IGL Discord ID'].join(','));
    for (const w of waitlist) {
      lines.push([w.position, escape(w.teamName), escape(w.iglDiscordId)].join(','));
    }
  }

  return lines.join('\n');
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Generates a clean SVG representation of a BGMI slot list.
 * Can be served directly as SVG or rasterized to PNG via `sharp`.
 */
export function buildSlotListSvg(options: {
  title: string;
  subtitle: string;
  status: string;
  stats: { total: number; confirmed: number; reserved: number; available: number; waitlisted: number };
  rows: SlotExportRow[];
}): string {
  const width = 1200;
  const cols = options.rows.length > 16 ? 2 : 1;
  const perCol = Math.ceil(options.rows.length / cols);
  const rowHeight = 44;
  const headerHeight = 165;
  const footerHeight = 64;
  const height = headerHeight + perCol * rowHeight + footerHeight;

  const statusColor =
    options.status === 'OPEN'
      ? '#10B981'
      : options.status === 'PAUSED'
        ? '#F59E0B'
        : '#EF4444';

  const rowNodes: string[] = [];
  options.rows.forEach((row, idx) => {
    const colIdx = Math.floor(idx / perCol);
    const localIdx = idx % perCol;
    const colWidth = cols === 2 ? 548 : 1120;
    const x = 40 + colIdx * (colWidth + 24);
    const y = headerHeight + localIdx * rowHeight;

    const isFilled = row.status === 'CONFIRMED';
    const isReserved = row.status === 'RESERVED';
    const isLocked = row.isLocked || row.status === 'LOCKED';

    const badgeColor = isFilled ? '#10B981' : isReserved ? '#F59E0B' : isLocked ? '#EF4444' : '#3F3F46';
    const label = isFilled
      ? row.teamName
      : isReserved
        ? row.reservedLabel || 'RESERVED'
        : isLocked
          ? 'LOCKED'
          : 'AVAILABLE';
    const textColor = isFilled ? '#FAFAFA' : isReserved ? '#FCD34D' : isLocked ? '#FCA5A5' : '#71717A';

    rowNodes.push(`
      <g transform="translate(${x}, ${y})">
        <rect x="0" y="0" width="${colWidth}" height="36" rx="6" fill="#141416" stroke="#242428" stroke-width="1"/>
        <rect x="0" y="0" width="5" height="36" rx="2" fill="${badgeColor}"/>
        <text x="18" y="23" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="14" font-weight="700" fill="${badgeColor}">${String(row.slotNumber).padStart(2, '0')}</text>
        <text x="54" y="23" font-family="Inter, system-ui, sans-serif" font-size="14" font-weight="600" fill="${textColor}">${escapeXml(label.slice(0, 34))}</text>
        <text x="${colWidth - 16}" y="22" text-anchor="end" font-family="ui-monospace, monospace" font-size="11" fill="#71717A">${isLocked ? 'LOCKED' : row.status}</text>
      </g>
    `);
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="#09090B"/>
  <rect x="20" y="20" width="${width - 40}" height="${height - 40}" rx="12" fill="#111113" stroke="#242428" stroke-width="1"/>
  <text x="44" y="64" font-family="Inter, system-ui, sans-serif" font-size="13" font-weight="600" fill="#10B981" letter-spacing="2">INFA QT — SLOT MANAGER</text>
  <text x="44" y="98" font-family="Inter, system-ui, sans-serif" font-size="28" font-weight="700" fill="#FAFAFA">${escapeXml(options.title.slice(0, 48))}</text>
  <text x="44" y="124" font-family="Inter, system-ui, sans-serif" font-size="13" fill="#A1A1AA">${escapeXml(options.subtitle)}</text>

  <rect x="${width - 180}" y="46" width="136" height="32" rx="6" fill="#09090B" stroke="${statusColor}" stroke-width="1"/>
  <text x="${width - 112}" y="67" text-anchor="middle" font-family="ui-monospace, monospace" font-size="12" font-weight="700" fill="${statusColor}">${escapeXml(options.status)}</text>

  <text x="44" y="150" font-family="ui-monospace, monospace" font-size="12" fill="#A1A1AA">TOTAL: ${options.stats.total}   |   FILLED: ${options.stats.confirmed}   |   RESERVED: ${options.stats.reserved}   |   OPEN: ${options.stats.available}   |   WAITLIST: ${options.stats.waitlisted}</text>

  ${rowNodes.join('\n')}

  <text x="44" y="${height - 32}" font-family="Inter, system-ui, sans-serif" font-size="12" fill="#71717A">INFA QT • Free BGMI Esports Management System</text>
  <text x="${width - 44}" y="${height - 32}" text-anchor="end" font-family="ui-monospace, monospace" font-size="12" fill="#52525B">infa-qt</text>
</svg>`;
}
