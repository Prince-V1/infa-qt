import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@infa-qt/db';
import { exchangeDiscordCode } from '@/lib/discordOAuth';
import { getWebEnv } from '@/lib/env';
import {
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  signSessionToken,
} from '@/lib/session';

export async function GET(req: NextRequest) {
  const env = getWebEnv();
  const code = req.nextUrl.searchParams.get('code');
  const state = req.nextUrl.searchParams.get('state');
  const expectedState = req.cookies.get(OAUTH_STATE_COOKIE_NAME)?.value;

  if (!code || !state || !expectedState || state !== expectedState) {
    return NextResponse.redirect(new URL('/?error=oauth_state_mismatch', env.NEXT_PUBLIC_APP_URL));
  }

  try {
    const { user, guilds } = await exchangeDiscordCode(code);

    await prisma.user.upsert({
      where: { id: user.id },
      create: {
        id: user.id,
        username: user.username,
        globalName: user.globalName,
        avatarUrl: user.avatarUrl,
      },
      update: {
        username: user.username,
        globalName: user.globalName,
        avatarUrl: user.avatarUrl,
      },
    });

    const token = signSessionToken(
      {
        user,
        guilds,
        exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
      },
      env.SESSION_SECRET
    );

    const res = NextResponse.redirect(new URL('/dashboard', env.NEXT_PUBLIC_APP_URL));
    res.cookies.delete(OAUTH_STATE_COOKIE_NAME);
    res.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 60 * 60,
      path: '/',
    });
    return res;
  } catch {
    return NextResponse.redirect(new URL('/?error=oauth_failed', env.NEXT_PUBLIC_APP_URL));
  }
}
