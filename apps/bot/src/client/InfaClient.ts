import { Client, Collection, GatewayIntentBits, Partials } from 'discord.js';
import type { PrismaClient } from '@infa-qt/db';
import { createLogger, type Logger } from '@infa-qt/shared';
import type { BotCommand } from '../types/command.js';
import type { BotEnv } from '../config/env.js';
import { PermissionService } from '../permissions/PermissionService.js';
import { AuditService } from '../services/AuditService.js';
import { ScrimService } from '../services/ScrimService.js';
import { SlotManagerService } from '../services/SlotManagerService.js';
import { SocialVerificationService } from '../services/SocialVerificationService.js';
import { UScrimService } from '../services/UScrimService.js';
import { TournamentService } from '../services/TournamentService.js';
import { ScreenshotVerificationService } from '../services/ScreenshotVerificationService.js';
import { PointTableService } from '../services/PointTableService.js';
import { IdpService } from '../services/IdpService.js';
import { RegistrationPanelService } from '../services/RegistrationPanelService.js';
import { ReportService } from '../services/ReportService.js';
import { EsportsProfileService } from '../services/EsportsProfileService.js';
import { AutomodService } from '../services/AutomodService.js';
import { ReminderService } from '../services/ReminderService.js';
import { ServerLogService } from '../services/ServerLogService.js';
import { AutoReactionService } from '../services/AutoReactionService.js';
import { TicketService } from '../services/TicketService.js';
import { VoiceStayService } from '../services/VoiceStayService.js';
import { UserModPermissionService } from '../services/UserModPermissionService.js';
import { SsChannelVerifyService } from '../services/SsChannelVerifyService.js';
import { TourneySetupService } from '../services/TourneySetupService.js';
import { MusicService } from '../services/MusicService.js';
import { JobScheduler } from '../schedulers/JobScheduler.js';
import { createOcrProvider } from '../providers/ocr/index.js';
import { SlidingWindowRateLimiter } from '../utils/rateLimiter.js';
import { IdempotencyGuard } from '../utils/idempotency.js';

export interface InfaServices {
  db: PrismaClient;
  logger: Logger;
  permissions: PermissionService;
  audit: AuditService;
  scrims: ScrimService;
  slotManager: SlotManagerService;
  socialVerify: SocialVerificationService;
  uscrims: UScrimService;
  tournaments: TournamentService;
  ssverify: ScreenshotVerificationService;
  ptmaker: PointTableService;
  idp: IdpService;
  regPanels: RegistrationPanelService;
  reports: ReportService;
  profiles: EsportsProfileService;
  automod: AutomodService;
  reminders: ReminderService;
  serverLogs: ServerLogService;
  autoReact: AutoReactionService;
  tickets: TicketService;
  voiceStay: VoiceStayService;
  userModPerms: UserModPermissionService;
  ssChannelVerify: SsChannelVerifyService;
  tourneySetup: TourneySetupService;
  music: MusicService;
  scheduler: JobScheduler;
  rateLimiter: SlidingWindowRateLimiter;
  idempotency: IdempotencyGuard;
}

export class InfaClient extends Client {
  public readonly commands = new Collection<string, BotCommand>();
  public readonly services: InfaServices;
  public readonly env: BotEnv;

  constructor(env: BotEnv, db: PrismaClient, botOwnerIds: Set<string>) {
    super({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildModeration,
        GatewayIntentBits.GuildExpressions,
        GatewayIntentBits.MessageContent,
      ],
      partials: [Partials.Message, Partials.Channel, Partials.Reaction],
    });

    this.env = env;
    const logger = createLogger('bot', env.LOG_LEVEL);
    const audit = new AuditService(db);
    const scrims = new ScrimService(db, audit);
    const slotManager = new SlotManagerService(db);
    const socialVerify = new SocialVerificationService(db, {
      aiVisionApiKey: env.AI_VISION_API_KEY || env.OPENAI_API_KEY,
    });
    const uscrims = new UScrimService(db, scrims, audit);
    const tournaments = new TournamentService(db, audit);
    const ocrProvider = createOcrProvider(env);
    const ssverify = new ScreenshotVerificationService(
      db,
      audit,
      ocrProvider,
      env.OCR_CONFIDENCE_THRESHOLD
    );
    const ptmaker = new PointTableService(db, audit);
    const idp = new IdpService(db, audit);
    const regPanels = new RegistrationPanelService(db, audit);
    const reports = new ReportService(db, audit);
    const profiles = new EsportsProfileService(db, audit);
    const automod = new AutomodService(db, audit);
    const reminders = new ReminderService(db, audit);
    const serverLogs = new ServerLogService(db);
    const autoReact = new AutoReactionService(db, botOwnerIds);
    const tickets = new TicketService(db);
    const voiceStay = new VoiceStayService(db);
    const userModPerms = new UserModPermissionService(db, botOwnerIds);
    const ssChannelVerify = new SsChannelVerifyService(db, {
      openaiApiKey: env.AI_VISION_API_KEY || env.OPENAI_API_KEY,
      geminiApiKey: env.GEMINI_API_KEY,
    });
    const tourneySetup = new TourneySetupService(db, ssChannelVerify.extractor);
    const music = new MusicService({ ytCookie: env.YT_COOKIE });

    this.services = {
      db,
      logger,
      permissions: new PermissionService(db, botOwnerIds),
      audit,
      scrims,
      slotManager,
      socialVerify,
      uscrims,
      tournaments,
      ssverify,
      ptmaker,
      idp,
      regPanels,
      reports,
      profiles,
      automod,
      reminders,
      serverLogs,
      autoReact,
      tickets,
      voiceStay,
      userModPerms,
      ssChannelVerify,
      tourneySetup,
      music,
      scheduler: undefined as unknown as JobScheduler,
      rateLimiter: new SlidingWindowRateLimiter(12, 15_000),
      idempotency: new IdempotencyGuard(15_000),
    };

    this.services.scheduler = new JobScheduler(this);
  }

  public registerCommands(commands: BotCommand[]): void {
    this.commands.clear();
    for (const cmd of commands) {
      this.commands.set(cmd.data.name, cmd);
    }
  }
}
