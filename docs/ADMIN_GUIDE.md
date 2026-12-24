# INFA QT — Administrator & Organizer Manual

All INFA QT esports features are **100% free** for every Discord community.

## 1. Initial Server Setup

1. Invite INFA QT using `/invite` (requests `ManageGuild`, `ManageRoles`, `ManageChannels`, `ManageMessages`, `SendMessages`, `EmbedLinks`, `AttachFiles`, `AddReactions`).
2. Run `/setup` to configure:
   - `timezone` (e.g. `Asia/Kolkata`)
   - `manager_role` & `moderator_role`
   - `mod_log_channel`, `scrim_log_channel`, `idp_log_channel`, `report_channel`
   - `default_scoring_preset` (`BGMI Official 10-Point` or `BGMI Classic 15-Point`)

## 2. Role-Based Access Control (RBAC)

Permissions are evaluated server-side on every command and dashboard request:
1. Bot Owners (`BOT_OWNER_IDS`) and Discord Server Owners / `Administrator` always pass.
2. Explicit `deniedRoleIds` in `/manageperms` override allow lists.
3. Explicit `allowedRoleIds` in `/manageperms` grant access to specific actions (`SCRIM_MANAGE`, `TOURNAMENT_MANAGE`, `SS_VERIFY_REVIEW`, `PT_MAKER_MANAGE`, `IDP_DISPATCH`, `REPORT_MODERATE`, `AUTOMOD_MANAGE`, `SERVER_SETUP`).
4. Guild Manager roles (`GuildSettings.managerRoleIds`) grant esports operations access; Moderator roles grant `REPORT_MODERATE` and `AUTOMOD_MANAGE`.

## 3. Slash Command Reference

### Scrims Management (`/scrims` & `/uscrims`)
- `/scrims create` — Create scrim with slots, reserved count, reg/slotlist channels, and auto-close schedule.
- `/scrims manage` — Open/close/complete/cancel scrim, manually assign or kick a slot, or post interactive Register/Cancel buttons.
- `/scrims reserve` — Reserve a slot number with a custom label.
- `/scrims slotlist` / `/scrims slotinfo` — Publish/refresh live slotlist embed or inspect team roster.
- `/scrims ban` / `/scrims unban` — Ban/unban Discord users or team tags.
- `/scrims settings` / `/scrims history` / `/scrims delete`
- `/uscrims` — Multi-configuration Ultimate Scrims interactive panels (`/uscrims panel|create|list|launch|toggle|delete`).

### Tournaments (`/tournament`)
- `/tournament create|manage|register|teams|results|standings|settings|delete`
- Supports multi-group brackets and custom placement + finish point formulas with BGMI tie-breakers (`TOTAL_POINTS`, `WWCD`, `PLACEMENT_POINTS`, `FINISH_POINTS`, `BEST_MATCH_POINTS`, `LATEST_MATCH_PLACEMENT`).

### Automation & Match Operations
- `/ssverify submit|review|list` — AI-assisted scoreboard extraction (`tesseract` free local OCR, `openai`, `gemini`, or `mock`) with duplicate-hash checks, anomaly detection, confidence score, and mandatory moderator `Approve` / `Reject` buttons.
- `/ptmaker create|add_score|adjust|view|export|publish` — Automated points tables with manual adjustment audits and CSV export.
- `/idp send|revoke|history` — Room ID/password distribution with configurable auto-delete timer; credentials are never logged.
- `/regpanel create|close|list` — Custom button or emoji reaction registration panels with entry limits, role restrictions, and optional auto-role assignment.

### Teams, Reports & Server Utilities
- `/team` & `/player` — Persistent BGMI team and player profile registries with verification badges and leaderboards.
- `/report create|list|view|resolve|stats|history` — Player/team reporting with evidence attachments and resolution history.
- `/automod toggle|config|status|purge` — Anti-invite, mention-limit, blocked-word filtering, exempt roles, and message purge.
- `/manageperms set|view|reset` — Granular role overrides per action.
- `/logs configure|recent`, `/server-settings view|welcome|timezone|categories`, `/embed`, `/reminder create|list|cancel`, `/prefix set|view`, `/stats`, `/ping`, `/help`, `/serverinfo`, `/botinfo`, `/invite`.
