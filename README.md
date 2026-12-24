# INFA QT — Discord Esports Management System

**INFA QT** is a complete, free, production-ready Discord esports management ecosystem built for **BGMI teams, scrim organizers, tournament organizers, and gaming communities**.

- **100% Free** — No subscriptions, no paywalls, no locked commands.
- **Design System** — Black (`#09090B`), Dark Charcoal (`#111113`), Dark Grey (`#141416`), White/Neutral Grey text, and subtle Emerald Green (`#10B981`) accent.

## Architecture

- `packages/shared` — Shared types, Zod schemas, RBAC permission definitions & templates, BGMI scoring presets, slot export builders (CSV/SVG), perceptual dHash & verification evaluation engine.
- `packages/db` — PostgreSQL + Prisma ORM schema, migrations (`0001_init`, `0002_esports_v2`), seed script, and embedded PGlite PostgreSQL test harness.
- `apps/bot` — `discord.js` v14 bot with 34 slash commands, live auto-updating slot embeds, button/modal/reaction handlers, transaction-safe `SlotManagerService`, `SocialVerificationService` (SHA-256 + perceptual dHash + Tesseract.js OCR + optional AI Vision), `PermissionService` (`OWNER_ID` + role-ID granular RBAC), and restart-safe `JobScheduler`.
- `apps/web` — Next.js 15 App Router + Tailwind CSS dashboard & authenticated REST API with Discord OAuth2, interactive drag-and-drop **Slot Manager**, **SS Verification** review dashboard, **Permissions (RBAC)** manager, **Matches**, Scrims, Tournaments, Teams, Players, Moderation, and Audit Logs.

## Quick Start

1. Copy `.env.example` to `.env` and fill in the **mandatory** variables (`DATABASE_URL`, `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `OWNER_ID`, `SESSION_SECRET`).
2. Install, generate Prisma client, migrate, and build:
   ```bash
   npm install
   npm run db:generate
   npm run db:migrate
   npm run build
   ```
3. Register Discord slash commands:
   ```bash
   npm run bot:register
   ```
4. Run automated tests:
   ```bash
   npm run test
   ```
5. Start services:
   - Discord Bot: `npm run bot:dev`
   - Web Dashboard & API: `npm run web:dev`

## Documentation

- [Installation Guide](docs/INSTALLATION.md)
- [Deployment Guide](docs/DEPLOYMENT.md)
- [Administrator Guide](docs/ADMIN_GUIDE.md)
- [Testing Report & Feature Status](docs/TESTING_AND_STATUS.md)
