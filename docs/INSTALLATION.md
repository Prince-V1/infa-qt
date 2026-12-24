# INFA QT — Installation Guide

## 1. Prerequisites

- **Node.js**: v20.0.0 or newer (verified on Node `v22.23.2`)
- **npm**: v10+
- **PostgreSQL**: 16+ (or Docker Engine + Docker Compose)
- **Discord Application**:
  1. Create an application in the [Discord Developer Portal](https://discord.com/developers/applications).
  2. Under **Bot**, create a bot token and enable **Server Members Intent** and **Message Content Intent** (for AutoMod & reaction panels).
  3. Under **OAuth2 -> General**, add your Redirect URI:
     - Local: `http://localhost:3000/api/auth/callback`
     - Production: `https://your-domain.com/api/auth/callback`
  4. Copy `Client ID`, `Client Secret`, and `Bot Token`.

## 2. Environment Setup

```bash
cp .env.example .env
```

Generate a strong `SESSION_SECRET` (at least 32 random bytes):

```bash
openssl rand -hex 32
```

Fill in `.env` with your PostgreSQL `DATABASE_URL`, `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI`, and `SESSION_SECRET`. Never commit `.env` to git.

## 3. Install, Migrate & Seed

```bash
npm install
npm run db:generate
npm run db:migrate
npm run db:seed
```

## 4. Register Slash Commands

For instant guild-scoped registration during development, set `DISCORD_DEV_GUILD_ID` in `.env`. Omit it to register globally across all servers:

```bash
npm run bot:register
```

## 5. Run in Development

```bash
# Terminal 1: Discord Bot
npm run bot:dev

# Terminal 2: Next.js Web Dashboard
npm run web:dev
```

Verify the web dashboard healthcheck at `http://localhost:3000/api/health`.
