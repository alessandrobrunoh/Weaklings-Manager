import type { ButtonInteraction } from "discord.js";
import type { ApiClient } from "../api/client.js";
import { createResponseEmbed } from '../embeds/theme.js';

/**
 * Answers a button no framework component claimed. Every button, including the legacy ids on
 * messages posted before the migration, belongs to a module in `src/modules/`.
 */
export async function handleButton(
  interaction: ButtonInteraction,
  _api: ApiClient,
): Promise<void> {
  const embed = createResponseEmbed(
    "warning",
    "Unknown Action",
    "Unknown button action.",
    "BUTTON SYSTEM",
  );
  await interaction.reply({ embeds: [embed], flags: ["Ephemeral"] });
}
