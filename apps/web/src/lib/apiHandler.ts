import { NextResponse } from 'next/server';
import { ApiAuthError, authorizeGuildAccess, getSessionFromCookies } from './session';

export async function withGuildAuth(
  guildId: string,
  handler: (ctx: Awaited<ReturnType<typeof authorizeGuildAccess>>) => Promise<NextResponse>
): Promise<NextResponse> {
  try {
    const session = await getSessionFromCookies();
    const auth = await authorizeGuildAccess(session, guildId);
    return await handler(auth);
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal server error' },
      { status: 500 }
    );
  }
}
