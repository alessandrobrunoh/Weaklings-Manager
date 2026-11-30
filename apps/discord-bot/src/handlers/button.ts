import {
  ActionRowBuilder,
  ButtonBuilder,
  ComponentType,
  ButtonInteraction,
  ButtonStyle,
  PermissionFlagsBits,
  ChannelType,
} from "discord.js";
import type { ApiClient } from "../api/client.js";
import type {
  PaginatedData,
  BattleSummary,
  GiveawayDetailView,
} from "../api/types.js";
import {
  buildGiveawayActionRow,
  buildGiveawayEmbed,
} from "../embeds/giveaway.embed.js";
import { buildBattleListEmbed } from "../embeds/battle.embed.js";
import { createResponseEmbed } from '../embeds/theme.js';
import { formatSilver } from '../format.js';
import { getSettingsService } from "../services/settings.js";
import { refreshSourceMessage } from "../services/source-message.js";
import {
  createPrivateTicketThread,
  fetchGuildChannel,
  staffRolePing,
  ticketThreadName,
} from "../services/application-ticket.js";
import {
  buildApplicationAlreadyOpenEmbed,
  buildApplicationClosedEmbed,
  buildApplicationFinalMessage,
  buildApplicationManageEmbed,
  buildApplicationNoPermissionEmbed,
  buildApplicationWelcomeComponents,
  buildApplicationWelcomeEmbed,
  buildApplicationFinalEmbed,
  buildApplicationErrorEmbed,
  buildTicketClosedEmbed,
  buildTicketComponents,
  buildTicketWelcomeEmbed,
  buildApplicationResolutionComponents,
  buildApplicationModal,
  type ApplicationResolutionAction,
} from "../embeds/application.embed.js";
import type { ApplicationView, GuildSettingsView, TicketView } from "../api/types.js";


/**
 * Handles all button interactions.
 */
export async function handleButton(
  interaction: ButtonInteraction,
  api: ApiClient,
): Promise<void> {
  const parts = interaction.customId.split(":");
  const [ns, action, ...rest] = parts;

  try {
    // Event buttons (`event:*`, `events:*`) belong to the events module (modules/events).
    if (ns === "giveaway") {
      await handleGiveawayButton(interaction, api, action, rest);
    } else if (ns === "battles") {
      await handleBattlesNav(interaction, api, action, rest);
    } else if (ns === "bank") {
      await handleBankButton(interaction, api, action, rest);
    } else if (ns === "application") {
      await handleApplicationButton(interaction, api, action, rest);
    } else if (ns === "ticket") {
      await handleTicketButton(interaction, api, action, rest);
    } else {
      const embed = createResponseEmbed(
        "warning",
        "Unknown Action",
        "Unknown button action.",
        "BUTTON SYSTEM",
      );
      await interaction.reply({ embeds: [embed], flags: ["Ephemeral"] });
    }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "An unexpected error occurred.";
    let errEmbed = createResponseEmbed(
      "error",
      "Button Action Failed",
      message,
      "BUTTON SYSTEM",
    );
    if (ns === 'application') {
      try {
        errEmbed = buildApplicationErrorEmbed(await getSettingsService(api.guildId).applicationsSettings());
      } catch {
        // Keep the generic error if settings are unavailable while handling an error.
      }
    }
    const reply = { embeds: [errEmbed], flags: ["Ephemeral"] as any };
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(reply);
    } else {
      await interaction.reply(reply);
    }
  }
}

async function handleTicketButton(
  interaction: ButtonInteraction,
  api: ApiClient,
  action: string,
  rest: string[],
): Promise<void> {
  if (action === 'close') {
    const ticketId = Number(rest[0]);
    if (!Number.isSafeInteger(ticketId) || ticketId <= 0) throw new Error('Invalid ticket ID.');
    await closeTicket(interaction, api, ticketId);
    return;
  }
  if (action !== 'create') throw new Error('Unknown ticket action.');
  await interaction.deferReply({ flags: ['Ephemeral'] });
  const settings = await getSettingsService(api.guildId).applicationsSettings();
  const guild = interaction.guild;
  if (!guild) throw new Error('I ticket possono essere aperti solo dentro un server.');
  const parentId = settings.discord_applications_channel_id;
  if (!parentId) throw new Error('Il canale dei ticket non è configurato.');
  const parent = await fetchGuildChannel(guild, parentId);
  if (!parent || parent.type !== ChannelType.GuildText) {
    throw new Error('Il canale dei ticket deve essere un canale testuale, non una categoria o un thread.');
  }
  const active = await api.get<TicketView | null>('api/tickets/active', interaction.user.id);
  if (active) {
    const existingThread = await fetchGuildChannel(guild, active.thread_id);
    if (!existingThread || !existingThread.isThread()) {
      // The user may have deleted the thread manually. Release the persisted
      // ticket before creating its replacement.
      await api.post(`api/tickets/${active.id}/close`, {}, interaction.user.id).catch(() => undefined);
    } else {
      await interaction.editReply({
        embeds: [createResponseEmbed('info', 'Ticket già aperto', `Hai già un ticket aperto: <#${active.thread_id}>.`, 'SUPPORT')],
      });
      return;
    }
  }
  const thread = await createPrivateTicketThread(
    parent,
    ticketThreadName(interaction.user.username, interaction.user.id),
    guild,
    interaction.user.id,
    settings.discord_applications_manage_role_id ?? null,
    `Support ticket opened by ${interaction.user.tag}`,
  );
  const ticket = await api.post<TicketView>(
    'api/tickets',
    { thread_id: thread.id, username: interaction.user.username },
    interaction.user.id,
  ).catch(async (error) => {
    await thread.delete('Ticket persistence failed').catch(() => undefined);
    throw error;
  });
  await thread.send({
    ...staffRolePing(settings.discord_applications_manage_role_id),
    embeds: [buildTicketWelcomeEmbed(settings)],
    components: buildTicketComponents(ticket.id),
  });
  await interaction.editReply({
    embeds: [createResponseEmbed(
      'success',
      'Ticket aperto',
      `Il tuo ticket privato è pronto: <#${thread.id}>.`,
      'SUPPORT',
    )],
  });
}

async function closeTicket(
  interaction: ButtonInteraction,
  api: ApiClient,
  ticketId: number,
): Promise<void> {
  const channel = interaction.channel;
  if (!channel?.isThread()) throw new Error('Il bottone di chiusura deve essere dentro un thread.');
  await interaction.deferReply({ flags: ['Ephemeral'] });
  const settings = await getSettingsService(api.guildId).applicationsSettings();
  const ticket = await api.post<TicketView>(`api/tickets/${ticketId}/close`, {}, interaction.user.id);
  await interaction.message.edit({
    embeds: [buildTicketClosedEmbed(settings)],
    components: buildTicketComponents(ticket.id).map((row) => {
      row.components.forEach((component) => component.setDisabled(true));
      return row;
    }),
  }).catch(() => undefined);
  const archiveChannelId = settings.discord_tickets_archive_channel_id;
  if (archiveChannelId) {
    const archiveChannel = await interaction.client.channels.fetch(archiveChannelId).catch(() => null);
    if (archiveChannel?.isTextBased() && !archiveChannel.isDMBased() && 'send' in archiveChannel) {
      if (interaction.guild && 'permissionOverwrites' in archiveChannel) {
        await archiveChannel.permissionOverwrites
          .edit(interaction.guild.id, { ViewChannel: false })
          .catch(() => undefined);
      }
      await archiveChannel.send({
        content: `Ticket archiviato: <#${channel.id}>`,
        allowedMentions: { parse: [] },
      }).catch(() => undefined);
    }
  }
  await channel.setLocked(true, 'Ticket closed').catch(() => undefined);
  await channel.setArchived(true, 'Ticket closed').catch(() => undefined);
  await interaction.editReply({
    embeds: [createResponseEmbed('success', 'Ticket chiuso', `Ticket #${ticket.id} chiuso.`, 'SUPPORT')],
  });
}

async function handleApplicationButton(
  interaction: ButtonInteraction,
  api: ApiClient,
  action: string,
  rest: string[],
): Promise<void> {
  if (action === 'create') {
    await promptForApplication(interaction, api);
    return;
  }

  const applicationId = Number(rest[0]);
  if (!Number.isSafeInteger(applicationId) || applicationId <= 0) {
    throw new Error('Invalid application ID.');
  }
  const settings = await getSettingsService(api.guildId).applicationsSettings();
  const member = interaction.member;
  const roleIds = member && 'roles' in member
    ? Array.isArray(member.roles) ? member.roles : [...member.roles.cache.keys()]
    : [];
  const isManager = Boolean(
    settings.discord_applications_manage_role_id && roleIds.includes(settings.discord_applications_manage_role_id),
  ) || (member && !Array.isArray(member.roles) && typeof member.permissions !== 'string' && member.permissions.has(PermissionFlagsBits.ManageGuild));

  if (action === 'manage') {
    if (!isManager) {
      await interaction.reply({
        embeds: [buildApplicationNoPermissionEmbed(settings)],
        flags: ['Ephemeral'],
      });
      return;
    }
    await interaction.reply({
      embeds: [buildApplicationManageEmbed(settings)],
      components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`application:accept:${applicationId}`).setLabel('Accept').setEmoji('✅').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`application:accept_trial:${applicationId}`).setLabel('Accept as Trial').setEmoji('🧪').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`application:decline:${applicationId}`).setLabel('Decline').setEmoji('❌').setStyle(ButtonStyle.Danger),
      )],
      flags: ['Ephemeral'],
    });
    return;
  }

  if (action !== 'close' && !isManager) {
    await interaction.reply({
      embeds: [buildApplicationNoPermissionEmbed(settings)],
      flags: ['Ephemeral'],
    });
    return;
  }
  if (action === 'close' && !isManager) {
    const active = await api.get<ApplicationView | null>('api/applications/active', interaction.user.id);
    if (!active || active.id !== applicationId) {
      await interaction.reply({ embeds: [buildApplicationNoPermissionEmbed(settings)], flags: ['Ephemeral'] });
      return;
    }
  }

  await interaction.deferReply({ flags: ['Ephemeral'] });
  if (action !== 'accept' && action !== 'accept_trial' && action !== 'decline' && action !== 'close') {
    throw new Error('Unknown application action.');
  }
  const resolutionAction: ApplicationResolutionAction = action;
  const resolved = await api.post<ApplicationView>(
    `api/applications/${applicationId}/${resolutionAction === 'accept_trial' ? 'accept' : resolutionAction}`,
    resolutionAction === 'accept_trial' ? { as_trial: true } : {},
    interaction.user.id,
  );
  if ((action === 'accept' || action === 'accept_trial') && interaction.guild) {
    const applicant = await interaction.guild.members.fetch(resolved.user_discord_id);
    if (settings.discord_auto_role_id) {
      await applicant.roles.remove(settings.discord_auto_role_id, 'Application accepted');
    }
    if (resolved.default_role_discord_id) {
      await applicant.roles.add(resolved.default_role_discord_id, 'Application accepted');
    }
    if (resolved.trial_role_discord_id) {
      await applicant.roles.add(resolved.trial_role_discord_id, 'Application accepted as trial');
    }
  }
  await finalizeApplicationChannel(interaction, settings, resolved, resolutionAction);
  await interaction.editReply({ embeds: [buildApplicationFinalEmbed(settings, resolutionAction)] });
}

/**
 * Opens the application form.
 *
 * Nothing is created here: `showModal` has to be the first response to the
 * click (a deferred interaction can no longer open a form), so every check and
 * every write happens once the applicant submits — see `handlers/modal.ts`.
 * The one thing worth checking first is whether applications are open at all,
 * since it would be unkind to make someone fill a form that cannot be sent.
 */
async function promptForApplication(interaction: ButtonInteraction, api: ApiClient): Promise<void> {
  const settings = await getSettingsService(api.guildId).applicationsSettings();
  if (!settings.discord_applications_open) {
    await interaction.reply({ embeds: [buildApplicationClosedEmbed(settings)], flags: ['Ephemeral'] });
    return;
  }
  await interaction.showModal(buildApplicationModal(settings));
}

async function finalizeApplicationChannel(
  interaction: ButtonInteraction,
  settings: GuildSettingsView,
  application: ApplicationView,
  action: ApplicationResolutionAction,
): Promise<void> {
  const channel = interaction.channel;
  if (!channel || !channel.isTextBased()) return;
  const isThread = channel.isThread();
  if (!isThread && 'permissionOverwrites' in channel) {
    await channel.permissionOverwrites.edit(application.user_discord_id, { ViewChannel: false }).catch(() => undefined);
    if (settings.discord_applications_archive_category_id && 'setParent' in channel) {
      await channel.setParent(settings.discord_applications_archive_category_id, { lockPermissions: false }).catch(() => undefined);
    }
  }
  // The clicked message can be the welcome message (Close) or the ephemeral
  // manager message (Accept/Decline). In both cases preserve custom IDs while
  // making the old controls visibly terminal.
  const terminalComponents = buildApplicationResolutionComponents(application.id, action);
  await interaction.message.edit({
    embeds: [buildApplicationFinalEmbed(settings, action)],
    components: terminalComponents,
  }).catch(() => undefined);

  // Accept/Decline are clicked from an ephemeral manager prompt, so also update
  // the persistent welcome message to prevent stale controls being reused.
  // Every match, not just the newest: a reopened ticket carries one welcome
  // message per round, and leaving the older ones live-looking invites clicks
  // that can only end in an error.
  if ('messages' in channel) {
    const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
    const welcomes = messages?.filter((message) => message.components.some((row) =>
      row.type === ComponentType.ActionRow && row.components.some((component) =>
        component.customId === `application:manage:${application.id}`,
      ),
    ));
    for (const welcome of welcomes?.values() ?? []) {
      await welcome.edit({
        embeds: [buildApplicationFinalEmbed(settings, action)],
        components: terminalComponents,
      }).catch(() => undefined);
    }
  }
  if ('send' in channel) {
    await channel.send(buildApplicationFinalMessage(settings, action)).catch(() => undefined);
  }
  if (isThread && settings.discord_tickets_archive_channel_id) {
    const archiveChannel = await interaction.client.channels.fetch(settings.discord_tickets_archive_channel_id).catch(() => null);
    if (archiveChannel?.isTextBased() && !archiveChannel.isDMBased() && 'send' in archiveChannel) {
      if (interaction.guild && 'permissionOverwrites' in archiveChannel) {
        await archiveChannel.permissionOverwrites
          .edit(interaction.guild.id, { ViewChannel: false })
          .catch(() => undefined);
      }
      await archiveChannel.send({
        content: `Application archiviata: <#${channel.id}>`,
        allowedMentions: { parse: [] },
      }).catch(() => undefined);
    }
  }
  if (isThread) {
    await channel.setLocked(true, 'Application resolved').catch(() => undefined);
    await channel.setArchived(true, 'Application resolved').catch(() => undefined);
  }
}

async function handleGiveawayButton(
  interaction: ButtonInteraction,
  api: ApiClient,
  action: string,
  rest: string[],
): Promise<void> {
  const giveawayId = Number(rest[0]);
  if (!Number.isSafeInteger(giveawayId) || giveawayId <= 0) {
    throw new Error("Invalid giveaway ID.");
  }

  await interaction.deferReply({ flags: ["Ephemeral"] });

  if (action !== "join" && action !== "leave") {
    throw new Error("Unknown giveaway action.");
  }

  try {
    const updated =
      action === "join"
        ? await api.post<GiveawayDetailView>(
            `api/giveaways/${giveawayId}/enter`,
            {},
            interaction.user.id,
          )
        : await api.delete<GiveawayDetailView>(
            `api/giveaways/${giveawayId}/enter`,
            interaction.user.id,
          );
    if (!updated) {
      throw new Error("Giveaway update returned no data.");
    }
    await interaction.message.edit({
      embeds: [buildGiveawayEmbed(updated)],
      components: [buildGiveawayActionRow(updated)],
    });
    const successEmbed = createResponseEmbed(
      "success",
      action === "join" ? "Entered Giveaway" : "Left Giveaway",
      action === "join"
        ? `You are now in **${updated.title}**. ${updated.entry_count} participant(s).`
        : `You left **${updated.title}**.`,
      "GIVEAWAY",
    );
    await interaction.editReply({ embeds: [successEmbed] });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Giveaway action failed.";
    const errEmbed = createResponseEmbed("error", "Giveaway Failed", message, "GIVEAWAY");
    await interaction.editReply({ embeds: [errEmbed] });
  }
}

async function handleBattlesNav(
  interaction: ButtonInteraction,
  api: ApiClient,
  action: string,
  rest: string[],
): Promise<void> {
  const currentPage = Number(rest[0]) ?? 1;
  const newPage =
    action === "next" ? currentPage + 1 : Math.max(1, currentPage - 1);

  await interaction.deferUpdate();

  const result = await api.get<PaginatedData<BattleSummary>>(
    "api/battles",
    interaction.user.id,
    { page: newPage, limit: 10 },
  );

  const embed = buildBattleListEmbed(
    result.items,
    result.current_page,
    result.total_pages,
  );

  const { ActionRowBuilder, ButtonBuilder, ButtonStyle } =
    await import("discord.js");
  const navRow = new ActionRowBuilder<
    InstanceType<typeof ButtonBuilder>
  >().addComponents(
    new ButtonBuilder()
      .setCustomId(`battles:prev:${newPage}`)
      .setLabel("◀ Prev")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(newPage <= 1),
    new ButtonBuilder()
      .setCustomId(`battles:next:${newPage}`)
      .setLabel("Next ▶")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(newPage >= result.total_pages),
  );

  await interaction.editReply({ embeds: [embed], components: [navRow] });
}

async function handleBankButton(
  interaction: ButtonInteraction,
  api: ApiClient,
  action: string,
  rest: string[],
): Promise<void> {
  if (action === "request_all") {
    await interaction.deferReply({ flags: ["Ephemeral"] });

    if (interaction.message.components.length > 0) {
      await refreshSourceMessage(interaction.message, () => ({ components: [] }));
    }

    const txs = await api.post<any[]>(
      "api/bank/transactions/withdraw",
      { all: true },
      interaction.user.id,
    );

    const total = txs.reduce((sum, tx) => sum + Number(tx.amount), 0);
    const totalFmt = formatSilver(total);

    const desc = [
      `• 💰 **Total Amount:** **${totalFmt} silver**`,
      `• 📄 **Transactions:** **${txs.length}** item(s)`,
      `• ⏳ **Status:** Withdrawal submitted to Officers`,
    ].join("\n");

    const embed = createResponseEmbed(
      "success",
      "Withdrawal Requested",
      desc,
      "GUILD BANK",
    );

    await interaction.editReply({ embeds: [embed] });
    return;
  }

  if (action === "accept") {
    const [txIdStr] = rest;
    const txId = Number(txIdStr);

    await interaction.deferReply({ flags: ["Ephemeral"] });

    try {
      await api.post<any>(
        "api/bank/transactions/withdraw/accept",
        { transaction_ids: [txId] },
        interaction.user.id,
      );

      try {
        await interaction.message.edit({ components: [] });
      } catch (e) {}

      const successEmbed = createResponseEmbed(
        "success",
        "Withdrawal Approved",
        `Withdrawal request **#${txId}** has been accepted and marked as paid.`,
        "GUILD BANK",
      );

      await interaction.editReply({ embeds: [successEmbed] });
    } catch (err: any) {
      const errEmbed = createResponseEmbed(
        "error",
        "Approval Failed",
        err.message || "Failed to accept withdrawal request.",
        "GUILD BANK",
      );
      await interaction.editReply({ embeds: [errEmbed] });
    }
    return;
  }

  if (action === "reject") {
    const [txIdStr] = rest;
    const txId = Number(txIdStr);

    await interaction.deferReply({ flags: ["Ephemeral"] });

    try {
      await api.post<any>(
        "api/bank/transactions/withdraw/reject",
        { transaction_ids: [txId] },
        interaction.user.id,
      );

      try {
        await interaction.message.edit({ components: [] });
      } catch (e) {}

      const rejectEmbed = createResponseEmbed(
        "error",
        "Withdrawal Rejected",
        `Withdrawal request **#${txId}** has been rejected.`,
        "GUILD BANK",
      );

      await interaction.editReply({ embeds: [rejectEmbed] });
    } catch (err: any) {
      const errEmbed = createResponseEmbed(
        "error",
        "Rejection Failed",
        err.message || "Failed to reject withdrawal request.",
        "GUILD BANK",
      );
      await interaction.editReply({ embeds: [errEmbed] });
    }
    return;
  }

  const errEmbed = createResponseEmbed(
    "warning",
    "Unknown Bank Action",
    "Unknown bank action.",
    "GUILD BANK",
  );
  await interaction.reply({ embeds: [errEmbed], flags: ["Ephemeral"] });
}
