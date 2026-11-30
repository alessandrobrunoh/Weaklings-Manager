import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
} from "discord.js";
import type { ApiClient } from "../api/client.js";
import type {
  EventDetailView,
  EventParticipant,
  EventSignupOptionsView,
  PaginatedData,
  EventView,
  BattleSummary,
} from "../api/types.js";
import {
  buildEventEmbed,
  buildEventReminderMessage,
  buildEventSummaryEmbed,
} from "../embeds/event.embed.js";
import { buildBattleListEmbed } from "../embeds/battle.embed.js";
import { createResponseEmbed } from '../embeds/theme.js';
import { formatSilver } from '../format.js';
import { FLASH_UNDO_WINDOW_MS, getPoller } from "../services/poller.js";
import {
  buildSignupRoleOptions,
  selectableSignupBuilds,
  signupRoles,
} from "../services/event-signup.js";
import {
  buildGuildSelectRow,
  buildRoleSelectCustomId,
  JOIN_GUILD_PENDING_FLASH,
  participatePath,
  resolveJoinGuilds,
} from "../services/event-join-guild.js";
import { eventJoinCopy } from "../services/event-join-copy.js";
import { ensureEventManagementAllowed } from "../services/event-authority.js";
import { resolveEventReminderThread } from "../services/event-announcement-thread.js";
import { flashCopy } from "../services/flash-copy.js";
import { refreshSourceMessage } from "../services/source-message.js";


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
    if (ns === "event") {
      await handleEventButton(interaction, api, action, rest);
    } else if (ns === "events") {
      await handleEventsNav(interaction, api, action, rest);
    } else if (ns === "battles") {
      await handleBattlesNav(interaction, api, action, rest);
    } else if (ns === "bank") {
      await handleBankButton(interaction, api, action, rest);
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
    const errEmbed = createResponseEmbed(
      "error",
      "Button Action Failed",
      message,
      "BUTTON SYSTEM",
    );
    const reply = { embeds: [errEmbed], flags: ["Ephemeral"] as any };
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(reply);
    } else {
      await interaction.reply(reply);
    }
  }
}

async function handleEventButton(
  interaction: ButtonInteraction,
  api: ApiClient,
  action: string,
  rest: string[],
): Promise<void> {
  if (action === "undo-flash") {
    await interaction.deferUpdate();
    const [eventIdStr] = rest;
    const eventId = Number(eventIdStr);
    try {
      if (!Number.isSafeInteger(eventId) || eventId <= 0) {
        throw new Error("Invalid event ID.");
      }
      const event = await api.get<EventDetailView>(
        `api/events/${eventId}`,
        interaction.user.id,
      );
      const createdAt = Date.parse(event.created_at);
      if (
        event.event_kind !== "flash" ||
        event.status !== "scheduled" ||
        !Number.isFinite(createdAt) ||
        Date.now() >= createdAt + FLASH_UNDO_WINDOW_MS
      ) {
        throw new Error(flashCopy(interaction.locale, "undoExpired"));
      }

      await api.post(
        `api/events/${eventId}/cancel`,
        {},
        interaction.user.id,
      );
      await getPoller(api.guildId)?.pollNow().catch((error) => {
        console.warn(`[Button] Could not refresh after undoing flash mass #${eventId}:`, error);
      });
      await interaction.editReply({
        embeds: [
          createResponseEmbed(
            "success",
            flashCopy(interaction.locale, "undoSuccessTitle"),
            flashCopy(interaction.locale, "undoSuccessBody", { id: eventId }),
            "FLASH MASS",
          ),
        ],
        components: [],
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : flashCopy(interaction.locale, "undoFailed");
      await interaction.editReply({
        embeds: [
          createResponseEmbed(
            "warning",
            flashCopy(interaction.locale, "undoUnavailableTitle"),
            message,
            "FLASH MASS",
          ),
        ],
        components: [],
      });
    }
    return;
  }

  if (action === "ping") {
    const [eventIdStr] = rest;
    const eventId = Number(eventIdStr);

    await interaction.deferReply({ flags: ["Ephemeral"] });
    if (!Number.isSafeInteger(eventId) || eventId <= 0) {
      throw new Error("Invalid event ID.");
    }
    if (!(await ensureEventManagementAllowed(interaction, api, eventId))) {
      return;
    }
    const thread = resolveEventReminderThread(interaction);

    const event = await api.post<EventView>(
      `api/events/${eventId}/remind`,
      {},
      interaction.user.id,
    );
    await thread.send(
      buildEventReminderMessage(event, interaction.guild?.preferredLocale),
    );

    const successEmbed = createResponseEmbed(
      "success",
      "Reminder Sent",
      `The reminder for event **#${eventId}** was posted in this thread.`,
      "GUILD EVENT",
    );
    await interaction.editReply({ embeds: [successEmbed] });
    return;
  }

  if (action === "leave") {
    const [eventIdStr] = rest;
    const eventId = Number(eventIdStr);

    await interaction.deferReply({ flags: ["Ephemeral"] });

    let event;
    try {
      event = await api.get<EventDetailView>(
        `api/events/${eventId}`,
        interaction.user.id,
      );
    } catch (err) {
      const errEmbed = createResponseEmbed(
        "error",
        "Fetch Error",
        "Failed to fetch event details.",
        "GUILD EVENT",
      );
      await interaction.editReply({ embeds: [errEmbed] });
      return;
    }

    const isParticipant = event.participants?.some(
      (p: EventParticipant) => p.discord_id === interaction.user.id,
    );
    if (!isParticipant) {
      const infoEmbed = createResponseEmbed(
        "info",
        "Not Signed Up",
        `You aren't signed up for event **#${eventId}** — nothing to leave.`,
        "GUILD EVENT",
      );
      await interaction.editReply({ embeds: [infoEmbed] });
      return;
    }

    try {
      await api.delete(
        `api/events/${eventId}/participate`,
        interaction.user.id,
      );
      await refreshSourceMessage(interaction.message, async () => ({
        embeds: [buildEventEmbed(
          await api.get<EventDetailView>(`api/events/${eventId}`, interaction.user.id),
          interaction.guild?.preferredLocale,
        )],
      }));

      const successEmbed = createResponseEmbed(
        "success",
        event.event_kind === "flash"
          ? flashCopy(interaction.locale, "leftTitle")
          : "Left Event",
        event.event_kind === "flash"
          ? flashCopy(interaction.locale, "leftBody", { id: eventId })
          : `You have successfully left event **#${eventId}**.`,
        "GUILD EVENT",
      );
      await interaction.editReply({ embeds: [successEmbed] });
    } catch (e) {
      console.error("Failed to leave event", e);
      const errEmbed = createResponseEmbed(
        "error",
        event.event_kind === "flash"
          ? flashCopy(interaction.locale, "leaveFailedTitle")
          : "Leave Failed",
        event.event_kind === "flash"
          ? flashCopy(interaction.locale, "leaveFailed")
          : "Failed to leave the event.",
        "GUILD EVENT",
      );
      await interaction.editReply({ embeds: [errEmbed] });
    }
    return;
  }

  if (action === "join") {
    const [eventIdStr] = rest;
    const eventId = Number(eventIdStr);

    await interaction.deferReply({ flags: ["Ephemeral"] });

    // Flash masses are binary: the signup-options select menu is comp-shaped
    // and answers 409 for them, so the kind decides the flow before any
    // comp-specific call is made.
    let eventDetail: EventDetailView;
    try {
      eventDetail = await api.get<EventDetailView>(
        `api/events/${eventId}`,
        interaction.user.id,
      );
    } catch (err) {
      console.error("Failed to fetch event for join", err);
      const errEmbed = createResponseEmbed(
        "error",
        "Fetch Error",
        "Failed to fetch event details.",
        "GUILD EVENT",
      );
      await interaction.editReply({ embeds: [errEmbed] });
      return;
    }

    // Resolve guild attribution for the signup: guild tenants are fixed,
    // alliance tenants need zero/one/many handling before anything is sent.
    let guildResolution;
    try {
      guildResolution = await resolveJoinGuilds(
        api,
        interaction.guildId!,
        eventId,
        interaction.user.id,
      );
    } catch (err) {
      console.error("Failed to resolve join guild attribution", err);
      const errEmbed = createResponseEmbed(
        "error",
        eventJoinCopy(interaction.locale, "guildsFetchFailedTitle"),
        eventJoinCopy(interaction.locale, "guildsFetchFailed"),
        "GUILD EVENT",
      );
      await interaction.editReply({ embeds: [errEmbed] });
      return;
    }
    if (guildResolution.kind === "none") {
      const warnEmbed = createResponseEmbed(
        "warning",
        eventJoinCopy(interaction.locale, "noGuildTitle"),
        eventJoinCopy(interaction.locale, "noGuildBody"),
        "GUILD EVENT",
      );
      await interaction.editReply({ embeds: [warnEmbed] });
      return;
    }
    const guildTenantId =
      guildResolution.kind === "resolved" ? guildResolution.guildTenantId : null;

    if (eventDetail.event_kind === "flash") {
      // In an alliance Discord the signup still needs a guild attribution;
      // with several eligible guilds the choice must precede the signup.
      if (guildResolution.kind === "choice") {
        const guildRow = buildGuildSelectRow(
          guildResolution.guilds,
          eventId,
          interaction.message.id,
          JOIN_GUILD_PENDING_FLASH,
          interaction.locale,
        );
        const guildEmbed = createResponseEmbed(
          "info",
          eventJoinCopy(interaction.locale, "chooseGuildTitle"),
          eventJoinCopy(interaction.locale, "chooseGuildBody", { id: eventId }),
          "GUILD EVENT",
        );
        await interaction.editReply({
          embeds: [guildEmbed],
          components: [guildRow],
        });
        return;
      }
      try {
        const updated = await api.post<EventDetailView>(
          participatePath(eventId, guildTenantId),
          { primary_build_id: null, secondary_build_id: null },
          interaction.user.id,
        );
        await refreshSourceMessage(interaction.message, () => ({
          embeds: [buildEventEmbed(updated, interaction.guild?.preferredLocale)],
        }));

        const massTime = updated.mass_time_utc ?? updated.event_date_utc;
        const massTs = Math.floor(new Date(massTime).getTime() / 1000);
        const successEmbed = createResponseEmbed(
          "success",
          flashCopy(interaction.locale, "joinedTitle"),
          flashCopy(interaction.locale, "joinedBody", {
            id: eventId,
            massTs,
          }),
          "FLASH MASS",
        );
        await interaction.editReply({ embeds: [successEmbed] });
      } catch (e) {
        console.error("Failed to join flash mass", e);
        const errEmbed = createResponseEmbed(
          "error",
          flashCopy(interaction.locale, "joinFailedTitle"),
          flashCopy(interaction.locale, "joinFailed"),
          "FLASH MASS",
        );
        await interaction.editReply({ embeds: [errEmbed] });
      }
      return;
    }

    let signupOptions;
    try {
      signupOptions = await api.get<EventSignupOptionsView>(
        `api/events/${eventId}/signup-options`,
        interaction.user.id,
      );
    } catch (err) {
      const errEmbed = createResponseEmbed(
        "error",
        "Fetch Error",
        "Failed to fetch event signup options.",
        "GUILD EVENT",
      );
      await interaction.editReply({ embeds: [errEmbed] });
      return;
    }

    // Alliance signups with several eligible guilds choose the guild first;
    // the role/build chain then carries the choice through to one submission.
    if (guildResolution.kind === "choice") {
      const guildRow = buildGuildSelectRow(
        guildResolution.guilds,
        eventId,
        interaction.message.id,
        "",
        interaction.locale,
      );
      const guildEmbed = createResponseEmbed(
        "info",
        eventJoinCopy(interaction.locale, "chooseGuildTitle"),
        eventJoinCopy(interaction.locale, "chooseGuildBody", { id: eventId }),
        "GUILD EVENT",
      );
      await interaction.editReply({
        embeds: [guildEmbed],
        components: [guildRow],
      });
      return;
    }

    const availableRoles = signupRoles(selectableSignupBuilds(signupOptions.builds));

    const {
      ActionRowBuilder,
      StringSelectMenuBuilder,
      StringSelectMenuOptionBuilder,
    } = await import("discord.js");

    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId(
        buildRoleSelectCustomId(eventId, interaction.message.id, guildTenantId),
      )
      .setPlaceholder("Select your Role")
      .addOptions(
        buildSignupRoleOptions(availableRoles).map((option) => {
          const menuOption = new StringSelectMenuOptionBuilder()
            .setLabel(option.label)
            .setValue(option.value);
          if (option.description) {
            menuOption.setDescription(option.description);
          }
          return menuOption;
        }),
      );

    const row = new ActionRowBuilder<
      InstanceType<typeof StringSelectMenuBuilder>
    >().addComponents(selectMenu);

    const infoEmbed = createResponseEmbed(
      "info",
      "Select Role",
      signupOptions.is_already_registered
        ? `🎯 You're already signed up — pick a role to change your build for event **#${eventId}**:`
        : `🎯 Choose your role for event **#${eventId}**:`,
      "GUILD EVENT",
    );

    await interaction.editReply({
      embeds: [infoEmbed],
      components: [row],
    });
    return;
  }

  const errEmbed = createResponseEmbed(
    "warning",
    "Unknown Event Action",
    "Unknown event button action.",
    "GUILD EVENT",
  );
  await interaction.reply({ embeds: [errEmbed], flags: ["Ephemeral"] });
}

async function handleEventsNav(
  interaction: ButtonInteraction,
  api: ApiClient,
  action: string,
  rest: string[],
): Promise<void> {
  const currentPage = Number(rest[0]) ?? 1;
  const newPage =
    action === "next" ? currentPage + 1 : Math.max(1, currentPage - 1);

  await interaction.deferUpdate();

  const result = await api.get<PaginatedData<EventView>>(
    "api/events",
    interaction.user.id,
    { page: newPage, limit: 10 },
  );

  const embed = buildEventSummaryEmbed(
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
      .setCustomId(`events:prev:${newPage}`)
      .setLabel("◀ Prev")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(newPage <= 1),
    new ButtonBuilder()
      .setCustomId(`events:next:${newPage}`)
      .setLabel("Next ▶")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(newPage >= result.total_pages),
  );

  await interaction.editReply({ embeds: [embed], components: [navRow] });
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
