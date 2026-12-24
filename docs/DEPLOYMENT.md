# INFA QT — Self-Hosting & Production Deployment Guide

## 1. Docker Compose Deployment (Recommended)

1. Copy `.env.example` to `.env` and configure production secrets:
   - `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`
   - `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`
   - `NEXT_PUBLIC_APP_URL` and `DISCORD_REDIRECT_URI` (e.g. `https://ops.yourdomain.com/api/auth/callback`)
   - `SESSION_SECRET` (64+ hex characters)
2. Register slash commands once:
   ```bash
   npm install && npm run bot:register
   ```
3. Build and start PostgreSQL, migration runner, Discord bot, and Next.js dashboard:
   ```bash
   docker compose up -d --build
   ```
4. Check container health:
   ```bash
   docker compose ps
   docker compose logs -f bot web
   ```

The `db-migrate` service runs `prisma migrate deploy` and `db:seed` automatically before `bot` and `web` start. Put a reverse proxy (Caddy or Nginx) with TLS in front of port `3000`.

## 2. Restart Recovery & Reliability

- **Scheduled Automation**: Scrim open/close timers, match reminders, recurring `/reminder` jobs, and `/idp` auto-delete timers are persisted in PostgreSQL (`ScheduledJob`, `IdpDispatch`, `Reminder`). On startup, `JobScheduler` sweeps any jobs that became due while offline.
- **Graceful Shutdown**: `SIGINT` and `SIGTERM` stop the scheduler, close the Discord Gateway connection, and disconnect Prisma cleanly.

## 3. Backup & Restoration

### Automated Daily Backup (PostgreSQL)

```bash
docker exec infa-qt-postgres pg_dump -U infa_qt -Fc infa_qt > backup_$(date +%Y%m%d).dump
```

### Restore from Backup

```bash
cat backup_YYYYMMDD.dump | docker exec -i infa-qt-postgres pg_restore -U infa_qt -d infa_qt --clean --if-exists
```

## 4. Security Checklist

- Keep `.env` chmod `600` on your VPS; never bake secrets into Docker images.
- Set `NODE_ENV=production` so OAuth2 session cookies are marked `Secure` and `HttpOnly`.
- Restrict `BOT_OWNER_IDS` strictly to platform operators.
- IDP Room IDs and Passwords are **never** persisted in `IdpDispatch` or `AuditLog` tables.
