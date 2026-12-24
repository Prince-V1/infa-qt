import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { buildDiscordAuthorizeUrl } from '@/lib/discordOAuth';
import { OAUTH_STATE_COOKIE_NAME } from '@/lib/session';

export async function GET() {
  const state = randomBytes(16).toString('hex');
  const url = buildDiscordAuthorizeUrl(state);
  const res = NextResponse.redirect(url);

  res.cookies.set(OAUTH_STATE_COOKIE_NAME, state, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 300,
    path: '/',
  });

  return res;
}
