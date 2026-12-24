import { PermissionFlagsBits } from 'discord.js';
import type { BotCommand } from '../types/command.js';
import { pingCommand } from './utility/ping.js';
import { helpCommand } from './utility/help.js';
import { setupCommand } from './utility/setup.js';
import { statsCommand } from './utility/stats.js';
import { inviteCommand } from './utility/invite.js';
import { serverinfoCommand } from './utility/serverinfo.js';
import { botinfoCommand } from './utility/botinfo.js';
import { scrimsCommand } from './scrims/scrims.js';
import { scrimAliasCommand } from './scrims/scrimAlias.js';
import { uscrimsCommand } from './scrims/uscrims.js';
import { tournamentCommand } from './tournament/tournament.js';
import { ssverifyCommand } from './automation/ssverify.js';
import { ptmakerCommand } from './automation/ptmaker.js';
import { idpCommand } from './automation/idp.js';
import { regpanelCommand } from './automation/regpanel.js';
import { reportCommand } from './reports/report.js';
import { reportSetupCommand } from './reports/reportSetup.js';
import { teamCommand } from './teams/team.js';
import { playerCommand } from './teams/player.js';
import { managepermsCommand } from './utility/manageperms.js';
import { automodCommand } from './moderation/automod.js';
import {
  tlockCommand,
  tunlockCommand,
  tclearCommand,
  tclearallCommand,
} from './moderation/tmod.js';
import { embedCommand } from './utility/embed.js';
import { reminderCommand } from './utility/reminder.js';
import { prefixCommand } from './utility/prefix.js';
import { logsCommand } from './utility/logs.js';
import { serverSettingsCommand } from './utility/serverSettings.js';
import { serverlogsCommand } from './utility/serverlogs.js';
import { autoreactCommand } from './utility/autoreact.js';
import { ticketCommand } from './utility/ticket.js';
import { vcCommand } from './utility/vc.js';
import { tallowCommand, tesportsCommand } from './moderation/tallow.js';
import { slotCommand } from './slots/slot.js';
import {
  verifyCommand,
  verificationStatusCommand,
  verificationSetupCommand,
} from './verification/verify.js';
import { ssSetupCommand } from './verification/ssSetup.js';
import { permissionsCommand } from './utility/permissions.js';
import {
  configCommand,
  setRoleCommand,
  setChannelCommand,
  profileCommand,
} from './utility/config.js';

// Discord-side slash command visibility defaults (hides staff/admin commands from ordinary members!)
// Server Admins can grant any specific role access inside:
// Server Settings → Integrations → INFA QT → Manage Commands.
const ADMIN_ONLY_COMMANDS = new Set([
  'setup',
  'config',
  'setrole',
  'setchannel',
  'permissions',
  'manageperms',
  'serverlogs',
  'server-settings',
  'logs',
  'automod',
  'tallow',
  'tesports',
  'prefix',
  'reportsetup',
  'ss-setup',
]);

const MANAGER_ONLY_COMMANDS = new Set([
  'help',
  'scrims',
  'scrim',
  'uscrims',
  'slot',
  'tournament',
  'ptmaker',
  'idp',
  'regpanel',
  'ssverify',
  'verification-setup',
  'autoreact',
  'ticket',
  'vc',
  'embed',
  'reminder',
  'tlock',
  'tunlock',
  'tclear',
  'tclearall',
]);

export function buildAllCommands(): BotCommand[] {
  const all = [
    setupCommand,
    configCommand,
    setRoleCommand,
    setChannelCommand,
    permissionsCommand,
    helpCommand,
    pingCommand,
    statsCommand,
    inviteCommand,
    serverinfoCommand,
    botinfoCommand,
    profileCommand,
    scrimsCommand,
    scrimAliasCommand,
    uscrimsCommand,
    slotCommand,
    tournamentCommand,
    verifyCommand,
    verificationStatusCommand,
    verificationSetupCommand,
    ssSetupCommand,
    ssverifyCommand,
    ptmakerCommand,
    idpCommand,
    regpanelCommand,
    reportCommand,
    reportSetupCommand,
    teamCommand,
    playerCommand,
    managepermsCommand,
    automodCommand,
    tlockCommand,
    tunlockCommand,
    tclearCommand,
    tclearallCommand,
    embedCommand,
    reminderCommand,
    prefixCommand,
    logsCommand,
    serverlogsCommand,
    autoreactCommand,
    ticketCommand,
    vcCommand,
    tallowCommand,
    tesportsCommand,
    serverSettingsCommand,
  ];

  // Apply Discord native visibility defaults without mutating public commands
  for (const cmd of all) {
    const name = cmd.data.name;
    if (ADMIN_ONLY_COMMANDS.has(name)) {
      cmd.data.setDefaultMemberPermissions(PermissionFlagsBits.Administrator);
    } else if (MANAGER_ONLY_COMMANDS.has(name)) {
      cmd.data.setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
    }
  }

  return all;
}
