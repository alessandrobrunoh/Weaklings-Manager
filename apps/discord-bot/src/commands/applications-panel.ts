import {
  ChatInputCommandInteraction,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { ApiClient } from '../api/client.js';
import { buildApplicationPanelMessage } from '../embeds/application.embed.js';
import { createResponseEmbed } from '../embeds/theme.js';
import { forgetSettingsService } from '../services/settings.js';
import { ApiError } from '../api/client.js';
import type { GuildSettingsView } from '../api/types.js';

async function readSettingsAsMember(api: ApiClient, discordId: string): Promise<GuildSettingsView> {
  try {
    return await api.get<GuildSettingsView>('api/admin/settings', discordId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      throw new Error('Per pubblicare il pannello serve il permesso `admin.settings.manage`.');
    }
    throw error;
  }
}

export const data = new SlashCommandBuilder()
  .setName('applications-panel')
  .setDescription('Pubblica la card delle application nel canale configurato')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

export async function execute(
  interaction: ChatInputCommandInteraction,
  api: ApiClient,
): Promise<void> {
  await interaction.deferReply({ flags: ['Ephemeral'] });
  // Read as the member, not through the bot's settings cache: the backend answers 403 without
  // `admin.settings.manage`, so nothing is posted before the permission is known.
  const settings = await readSettingsAsMember(api, interaction.user.id);
  const channelId = settings.discord_applications_channel_id;
  if (!channelId) {
    throw new Error('Configura prima il canale delle application dal pannello admin.');
  }

  const channel = await interaction.client.channels.fetch(channelId);
  if (!channel?.isTextBased() || channel.isDMBased()) {
    throw new Error('Il canale delle application non è un canale testuale del server.');
  }

  const panel = await channel.send(buildApplicationPanelMessage(settings));
  await api.put('api/admin/settings', { discord_applications_panel_message_id: panel.id }, interaction.user.id);
  // The poller edits the panel by this id; the next settings read must see it.
  if (api.guildId) forgetSettingsService(api.guildId);
  await interaction.editReply({
    embeds: [createResponseEmbed('success', 'Application panel', 'La card delle application è stata pubblicata.', 'APPLICATIONS')],
  });
}
