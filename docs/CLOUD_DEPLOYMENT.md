# INFA QT — Cloud Deployment Guide (Bot + Render API + Vercel Dashboard)

This architecture runs **zero dependencies on your PC or `localhost`** after deployment:

```
┌──────────────────┐        ┌──────────────────────┐        ┌───────────────────────┐
│  Discord Users   │◄──────►│  infa-qt-bot (24/7)  │◄──────►│  PostgreSQL Database  │
│  & Servers       │        │  Persistent Worker   │        │  (Render / Neon /     │
└──────────────────┘        │  Health :3001        │        │   Supabase)           │
                            └──────────▲───────────┘        └───────────▲───────────┘
                                       │ x-infa-internal-secret         │
┌──────────────────┐        ┌──────────┴───────────┐                    │
│  Vercel          │ /api/* │  infa-qt-api (Render)│────────────────────┘
│  Next.js         │───────►│  Express REST API    │
│  Dashboard       │ proxy  │  /health & /ready    │
└──────────────────┘        └──────────────────────┘
```

---

## 1. Discord Developer Portal Setup

1. Create an application at `https://discord.com/developers/applications`.
2. Under **Bot**:
   - Copy **Bot Token** → `DISCORD_BOT_TOKEN`.
   - Enable **Server Members Intent** and **Message Content Intent**.
3. Under **OAuth2 → Redirects**:
   - Add your **production Vercel URL callback**:
     ```
     https://<your-vercel-app>.vercel.app/api/auth/callback
     ```
   - Copy **Client ID** (`DISCORD_CLIENT_ID`) and **Client Secret** (`DISCORD_CLIENT_SECRET`).
4. Invite the bot with permissions: `Manage Roles`, `Manage Channels`, `Manage Messages`, `Send Messages`, `Embed Links`, `Attach Files`, `Read Message History`, `Add Reactions`.

---

## 2. Backend API & Discord Bot — Render

Use the included [`render.yaml`](../render.yaml) Blueprint:

1. Push this repo to GitHub.
2. In Render → **New → Blueprint** → select your repository.
3. Render automatically creates:
   - `infa-qt-db` (PostgreSQL)
   - `infa-qt-api` (Express Web Service, health check at `/health`)
   - `infa-qt-bot` (Persistent Node.js Background Worker with auto-reconnect, exponential login backoff, crash logging, `SIGTERM`/`SIGINT` shutdown, and health server on `:3001`)
4. Fill in the prompted environment variables:
   - On `infa-qt-api`:
     - `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN`, `OWNER_ID`
     - `DASHBOARD_URL`: `https://<your-vercel-app>.vercel.app`
     - `ALLOWED_ORIGINS`: `https://<your-vercel-app>.vercel.app`
     - `DISCORD_REDIRECT_URI`: `https://<your-vercel-app>.vercel.app/api/auth/callback`
     - `BOT_INTERNAL_URL`: `http://infa-qt-bot:3001` *(private network hostname on Render)* — or leave blank if bot is on another host without an internal URL.
   - On `infa-qt-bot`:
     - `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, `OWNER_ID`
     - `INTERNAL_API_SECRET`: copy the auto-generated value from `infa-qt-api` so API→Bot live slotlist refresh & role sync work securely.
     - `AUTO_REGISTER_COMMANDS=true` registers slash commands automatically on boot!
5. Verify API health:
   ```
   GET https://<your-render-api>.onrender.com/health
   ```
   Returns live `database.status` (`connected`) and `bot.status` (`connected`, `pingMs`, `guilds`).

> **Free-tier alternative for the persistent bot**: If you prefer not to use a paid Render Worker, run `infa-qt-bot` on any free-tier container host or VPS using `docker/Dockerfile.bot` or `pm2 start ecosystem.config.cjs --only infa-qt-bot` pointing to the same `DATABASE_URL`.

---

## 3. Dashboard — Vercel

1. Import the same GitHub repository into **Vercel** (root directory = repo root; [`vercel.json`](../vercel.json) is preconfigured).
2. Add Environment Variables in Vercel:
   - `BACKEND_API_URL`: `https://<your-render-api>.onrender.com` *(used by `next.config.ts` to proxy `/api/*` same-origin so Discord OAuth2 HTTP-only cookies work reliably in every browser)*
   - `NEXT_PUBLIC_APP_URL`: `https://<your-vercel-app>.vercel.app`
   - `DATABASE_URL`: same PostgreSQL URL (only needed if running Next.js API routes directly without `BACKEND_API_URL`)
   - `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `SESSION_SECRET`, `OWNER_ID`
   - `DISCORD_REDIRECT_URI`: `https://<your-vercel-app>.vercel.app/api/auth/callback`
3. Deploy! Every dashboard request to `/api/*` is securely forwarded to your Render Express API.

---

## 4. Verification Checklist After Deploy

- [ ] `https://<render-api>.onrender.com/health` returns HTTP `200` with `database.status: "connected"` and `bot.status: "connected"`.
- [ ] Discord bot is **Online** with slash commands (`/slot`, `/scrim`, `/verify`, `/permissions`, etc.) visible in your server.
- [ ] Visiting `https://<vercel-app>.vercel.app` → **Sign in with Discord** redirects cleanly back to `/dashboard`.
- [ ] Dragging/dropping a slot in **Slot Manager** persists to PostgreSQL and refreshes the live Discord slotlist embed.
- [ ] Stopping your local PC leaves the bot, API, and dashboard 100% online.
