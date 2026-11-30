import type {
  ChatInputCommandInteraction,
  ContextMenuCommandBuilder,
  MessageContextMenuCommandInteraction,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
} from 'discord.js';
import type { ApiClient } from '../api/client.js';

export interface BotCommand {
  data: SlashCommandBuilder | SlashCommandOptionsOnlyBuilder | SlashCommandSubcommandsOnlyBuilder;
  execute(interaction: ChatInputCommandInteraction, api: ApiClient): Promise<void>;
}

export interface BotMessageCommand {
  data: ContextMenuCommandBuilder;
  execute(interaction: MessageContextMenuCommandInteraction, api: ApiClient): Promise<void>;
}

/**
 * All registered legacy bot commands. Every command moved to a framework module
 * (`src/modules/`), so none is left.
 */
export const commands = new Map<string, BotCommand>();

/**
 * Message context-menu commands share registration but use a separate interaction dispatcher.
 * None is left: "Flash mass" moved to the events module.
 */
export const messageCommands = new Map<string, BotMessageCommand>();
