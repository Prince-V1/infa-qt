import type {
  AutocompleteInteraction,
  ChatInputCommandInteraction,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
} from 'discord.js';
import type { PermissionAction } from '@infa-qt/shared';

export type SlashCommandDefinition =
  | SlashCommandBuilder
  | SlashCommandOptionsOnlyBuilder
  | SlashCommandSubcommandsOnlyBuilder;

export interface CommandContext {
  // Services will be attached cleanly via InfaClient container
  client: import('../client/InfaClient.js').InfaClient;
}

export interface BotCommand {
  data: SlashCommandDefinition;
  /** Default permission action checked before execution (if omitted, handler handles per-subcommand checks). */
  requiredAction?: PermissionAction;
  /** Cooldown override in ms */
  cooldownMs?: number;
  execute(interaction: ChatInputCommandInteraction, ctx: CommandContext): Promise<void>;
  autocomplete?(interaction: AutocompleteInteraction, ctx: CommandContext): Promise<void>;
}
