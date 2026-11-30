import type { ModalSubmitInteraction } from 'discord.js';
import type { ApiClient } from '../api/client.js';
import { createResponseEmbed } from '../embeds/theme.js';

/**
 * Answers a form no framework component claimed. Every form, including the ones opened under a
 * legacy id before the migration, belongs to a module in `src/modules/`.
 */
export async function handleModal(
  interaction: ModalSubmitInteraction,
  _api: ApiClient,
): Promise<void> {
  await interaction.reply({
    embeds: [
      createResponseEmbed('warning', 'Unknown Form', 'Unknown form submission.', 'BOT SYSTEM'),
    ],
    flags: ['Ephemeral'],
  });
}
