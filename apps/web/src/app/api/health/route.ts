import { NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';

export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return NextResponse.json({ ok: true, service: 'infa-qt-web', freePolicy: true });
  } catch {
    return NextResponse.json({ ok: false, error: 'Database unreachable' }, { status: 503 });
  }
}
