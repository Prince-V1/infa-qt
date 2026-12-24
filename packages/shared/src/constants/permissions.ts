export const MODULE_KEYS = [
  'scrims',
  'uscrims',
  'tournaments',
  'matches',
  'slots',
  'teams',
  'players',
  'ssverify',
  'verification',
  'ptmaker',
  'idp',
  'reports',
  'moderation',
  'settings',
  'permissions',
] as const;

export type ModuleKey = (typeof MODULE_KEYS)[number];

export const PERMISSION_ACTIONS = [
  // Scrims
  'SCRIM_CREATE',
  'SCRIM_MANAGE',
  'SCRIM_REGISTER',
  'SCRIM_ROOM_SHARE',
  // Tournaments
  'TOURNAMENT_CREATE',
  'TOURNAMENT_EDIT',
  'TOURNAMENT_MANAGE',
  'TOURNAMENT_REGISTER',
  'TOURNAMENT_RESULTS',
  // Slot Manager
  'SLOT_CREATE',
  'SLOT_MANAGE',
  'SLOT_RESERVE',
  'SLOT_LOCK',
  'SLOT_EXPORT',
  'SLOT_OVERRIDE',
  // Teams & Players
  'TEAM_CREATE',
  'TEAM_REGISTER',
  'TEAM_MANAGE',
  // Verification (Scoreboard + Social SS)
  'SS_VERIFY_SUBMIT',
  'SS_VERIFY_VIEW',
  'SS_VERIFY_REVIEW',
  'SS_VERIFY_SETUP',
  // Automation
  'PT_MAKER_MANAGE',
  'IDP_DISPATCH',
  // Moderation & Reports
  'REPORT_CREATE',
  'REPORT_MODERATE',
  'ANNOUNCE_MANAGE',
  'AUTOMOD_MANAGE',
  // Administration
  'SERVER_SETUP',
  'PERMISSIONS_MANAGE',
] as const;

export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];

export const PERMISSION_DENIED_MESSAGE = "You don't have permission to use this command.";

export const PERMISSION_DESCRIPTIONS: Record<PermissionAction, { label: string; category: string; description: string }> = {
  SCRIM_CREATE: { label: 'Create Scrims', category: 'Scrims', description: 'Create new scrim events and schedules' },
  SCRIM_MANAGE: { label: 'Manage Scrims', category: 'Scrims', description: 'Edit scrims, slots, registrations, and bans' },
  SCRIM_REGISTER: { label: 'Register for Scrims', category: 'Scrims', description: 'Register teams into open scrims' },
  SCRIM_ROOM_SHARE: { label: 'Share Room Info', category: 'Scrims', description: 'Distribute room ID and password to participants' },
  TOURNAMENT_CREATE: { label: 'Create Tournaments', category: 'Tournaments', description: 'Create new tournament brackets and events' },
  TOURNAMENT_EDIT: { label: 'Edit Tournaments', category: 'Tournaments', description: 'Update tournament settings, info, and schedule' },
  TOURNAMENT_MANAGE: { label: 'Manage Tournaments', category: 'Tournaments', description: 'Full tournament slot and registration management' },
  TOURNAMENT_REGISTER: { label: 'Register for Tournaments', category: 'Tournaments', description: 'Register teams into open tournaments' },
  TOURNAMENT_RESULTS: { label: 'Publish Results', category: 'Tournaments', description: 'Submit match results and publish leaderboards' },
  SLOT_CREATE: { label: 'Create Slots', category: 'Slot Manager', description: 'Initialize slot lists for scrims and tournaments' },
  SLOT_MANAGE: { label: 'Manage Slots', category: 'Slot Manager', description: 'Assign, remove, move, and swap team slots' },
  SLOT_RESERVE: { label: 'Reserve Slots', category: 'Slot Manager', description: 'Reserve VIP slots and manage expirations' },
  SLOT_LOCK: { label: 'Lock / Unlock Slots', category: 'Slot Manager', description: 'Lock slots against changes or unlock them' },
  SLOT_EXPORT: { label: 'Export Slot Lists', category: 'Slot Manager', description: 'Export slots as CSV, Excel, or PNG image' },
  SLOT_OVERRIDE: { label: 'Override Slot Limits', category: 'Slot Manager', description: 'Bypass closed/paused registration or limits' },
  TEAM_CREATE: { label: 'Create Teams', category: 'Teams', description: 'Create new team profiles' },
  TEAM_REGISTER: { label: 'Register Teams', category: 'Teams', description: 'Register teams in events' },
  TEAM_MANAGE: { label: 'Manage Teams', category: 'Teams', description: 'Edit rosters, verify, or remove teams' },
  SS_VERIFY_SUBMIT: { label: 'Submit Verification SS', category: 'Verification', description: 'Upload verification screenshots' },
  SS_VERIFY_VIEW: { label: 'View Pending SS', category: 'Verification', description: 'View pending verification submissions and history' },
  SS_VERIFY_REVIEW: { label: 'Review Screenshots', category: 'Verification', description: 'Approve or reject verification submissions' },
  SS_VERIFY_SETUP: { label: 'Setup Campaigns', category: 'Verification', description: 'Create, edit, or toggle verification campaigns' },
  PT_MAKER_MANAGE: { label: 'Manage Points Tables', category: 'Automation', description: 'Generate and edit BGMI points tables' },
  IDP_DISPATCH: { label: 'Dispatch IDP', category: 'Automation', description: 'Send auto-expiring room ID & password embeds' },
  REPORT_CREATE: { label: 'Create Reports', category: 'Moderation', description: 'Submit player or team misconduct reports' },
  REPORT_MODERATE: { label: 'Moderate Reports', category: 'Moderation', description: 'Review, investigate, and resolve reports' },
  ANNOUNCE_MANAGE: { label: 'Manage Announcements', category: 'Moderation', description: 'Post server announcements and embeds' },
  AUTOMOD_MANAGE: { label: 'Manage AutoMod', category: 'Moderation', description: 'Configure server AutoMod protections' },
  SERVER_SETUP: { label: 'Server Setup', category: 'Administration', description: 'Configure channels, roles, and modules' },
  PERMISSIONS_MANAGE: { label: 'Manage Permissions', category: 'Administration', description: 'Assign and edit bot permissions for roles' },
};

export const ROLE_TEMPLATES: Record<string, { label: string; description: string; permissions: PermissionAction[] }> = {
  TOURNAMENT_MANAGER: {
    label: 'Tournament Manager',
    description: 'Create and manage tournaments, registrations, slots, and results.',
    permissions: [
      'TOURNAMENT_CREATE',
      'TOURNAMENT_EDIT',
      'TOURNAMENT_MANAGE',
      'TOURNAMENT_RESULTS',
      'SLOT_CREATE',
      'SLOT_MANAGE',
      'SLOT_RESERVE',
      'SLOT_LOCK',
      'SLOT_EXPORT',
      'PT_MAKER_MANAGE',
    ],
  },
  SCRIM_MANAGER: {
    label: 'Scrim Manager',
    description: 'Create scrims, manage slots, register/remove teams, and share room info.',
    permissions: [
      'SCRIM_CREATE',
      'SCRIM_MANAGE',
      'SCRIM_ROOM_SHARE',
      'SLOT_CREATE',
      'SLOT_MANAGE',
      'SLOT_RESERVE',
      'SLOT_LOCK',
      'SLOT_EXPORT',
      'IDP_DISPATCH',
      'TEAM_MANAGE',
    ],
  },
  SLOT_MANAGER: {
    label: 'Slot Manager',
    description: 'Create, assign, remove, swap, reserve, lock, unlock, and export slots.',
    permissions: [
      'SLOT_CREATE',
      'SLOT_MANAGE',
      'SLOT_RESERVE',
      'SLOT_LOCK',
      'SLOT_EXPORT',
    ],
  },
  MODERATOR: {
    label: 'Moderator',
    description: 'Moderate reports, announcements, and AutoMod rules.',
    permissions: ['REPORT_MODERATE', 'ANNOUNCE_MANAGE', 'AUTOMOD_MANAGE'],
  },
  VERIFICATION_MANAGER: {
    label: 'Verification Manager',
    description: 'View pending screenshots, approve/reject submissions, and inspect history.',
    permissions: ['SS_VERIFY_VIEW', 'SS_VERIFY_REVIEW', 'SS_VERIFY_SETUP'],
  },
  MEMBER: {
    label: 'Member',
    description: 'Standard community member permissions.',
    permissions: [
      'SCRIM_REGISTER',
      'TOURNAMENT_REGISTER',
      'TEAM_CREATE',
      'TEAM_REGISTER',
      'SS_VERIFY_SUBMIT',
      'REPORT_CREATE',
    ],
  },
};

export const ACTION_DEFAULT_DISCORD_PERMS: Record<PermissionAction, bigint[]> = {
  SCRIM_CREATE: [0x20n],
  SCRIM_MANAGE: [0x20n], // ManageGuild
  SCRIM_REGISTER: [],
  SCRIM_ROOM_SHARE: [0x10n],
  TOURNAMENT_CREATE: [0x20n],
  TOURNAMENT_EDIT: [0x20n],
  TOURNAMENT_MANAGE: [0x20n],
  TOURNAMENT_REGISTER: [],
  TOURNAMENT_RESULTS: [0x20n],
  SLOT_CREATE: [0x20n],
  SLOT_MANAGE: [0x20n],
  SLOT_RESERVE: [0x20n],
  SLOT_LOCK: [0x20n],
  SLOT_EXPORT: [0x20n],
  SLOT_OVERRIDE: [0x8n], // Administrator
  TEAM_CREATE: [],
  TEAM_REGISTER: [],
  TEAM_MANAGE: [0x20n],
  SS_VERIFY_SUBMIT: [],
  SS_VERIFY_VIEW: [0x10n],
  SS_VERIFY_REVIEW: [0x10n], // ManageChannels
  SS_VERIFY_SETUP: [0x20n],
  PT_MAKER_MANAGE: [0x10n],
  IDP_DISPATCH: [0x10n],
  REPORT_CREATE: [],
  REPORT_MODERATE: [0x2000n], // ManageMessages
  ANNOUNCE_MANAGE: [0x2000n],
  AUTOMOD_MANAGE: [0x20n],
  SERVER_SETUP: [0x8n], // Administrator
  PERMISSIONS_MANAGE: [0x8n], // Administrator
};
