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


// Import all commands. The event commands (`/event`, `/flash`, `/join`, `/leave`, "Flash mass")
// live in the events module (src/modules/events).
import * as balance from './balance.js';
import * as balanceRequest from './balance-request.js';
import * as battles from './battles.js';
import * as users from './users.js';
import * as link from './link.js';
import * as register from './register.js';
import * as player from './player.js';
import * as me from './me.js';
import * as roster from './roster.js';
import * as rank from './rank.js';
import * as leaderboard from './leaderboard.js';
import * as xp from './xp.js';
import * as applicationsPanel from './applications-panel.js';
import * as build from './build.js';

/**
 * All registered bot commands.
 * Each key is the command name used for dispatch.
 */
export const commands = new Map<string, BotCommand>([
  ['balance', balance],
  ['balance-request', balanceRequest],
  ['battles', battles],
  ['users', users],
  ['link', link],
  ['register', register],
  ['player', player],
  ['me', me],
  ['roster', roster],
  ['rank', rank],
  ['leaderboard', leaderboard],
  ['xp', xp],
  ['applications-panel', applicationsPanel],
  ['build', build],
]);

/**
 * Message context-menu commands share registration but use a separate interaction dispatcher.
 * None is left: "Flash mass" moved to the events module.
 */
export const messageCommands = new Map<string, BotMessageCommand>();
