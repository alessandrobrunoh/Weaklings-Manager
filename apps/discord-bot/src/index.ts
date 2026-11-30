import {
  Client,
  GatewayIntentBits,
  Events,
  type ButtonInteraction,
  type Interaction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { config } from "./config.js";
import { ApiClient } from "./api/client.js";
import type {
  AlbionLinkStatus,
  AwardMessageRequest,
  AwardMessageResponse,
} from "./api/types.js";
import { commands, messageCommands } from "./commands/index.js";
import { handleButton } from "./handlers/button.js";
import { handleModal } from "./handlers/modal.js";
import { PollerManager } from "./services/poller-manager.js";
import { eventsRuntimeAdapter } from "./services/events-runtime.js";
import { setEventsRuntime } from "./modules/events/runtime.js";
import { assignJoinRole } from "./services/join-role.js";
import { initSettingsService, getSettingsService, forgetSettingsService } from "./services/settings.js";
import { initMessageXpGate, getMessageXpGate } from "./services/message-xp-gate.js";
import { registerCommands } from "./services/registry.js";
import {
  executeMessageContextCommand,
  executeSlashCommand,
} from "./services/command-gate.js";
import {
  fetchTenantStatus,
  isRegisteredTenant,
  requireRegisteredTenant,
  tenantBrandName,
} from "./services/tenant-gate.js";
import { createResponseEmbed } from "./embeds/theme.js";
import { withBrandName } from "./embeds/branding.js";
import { safeErrorReply } from "./services/interaction-reply.js";
import { actorApiFor } from "./services/actor.js";
import {
  CapabilityCache,
  FrameworkRegistry,
  FrameworkRouter,
  PendingConfirmations,
  TenantCapabilityCache,
  tenantGate,
} from "./framework/index.js";
import { frameworkCommands, frameworkModules } from "./modules/index.js";

const THREAD_AUTOCREATE_BUILD_MARKER = "event-thread-signup-message-2026-08-16";

/**
 * Albion Guild Manager — Discord Bot
 *
 * Entry point. Boots the discord.js client, registers slash commands,
 * wires up interaction handlers, and starts the polling service.
 */
async function main(): Promise<void> {
  console.log("🤖 Albion Guild Manager Bot starting…");
  console.log(`[Bot] Build marker: ${THREAD_AUTOCREATE_BUILD_MARKER}`);

  // Unscoped API client. Every call that touches tenant data must go through a
  // `withGuild(...)` copy of it: the backend resolves the tenant database from
  // the `X-Guild-Id` header and rejects an unscoped request with a 400 (see
  // apps/backend/crates/identity/src/tenant.rs). Only the tenant-status lookup and the
  // onboarding endpoints are safe to call unscoped.
  const api = new ApiClient(config.BACKEND_URL, config.BOT_API_SECRET);
  // Channel/role IDs now live in the backend's admin Settings instead of this
  // process's own env vars — see services/settings.ts. One cache per guild.
  initSettingsService(api);
  // Lets the message-XP handler below skip a call it already knows the
  // backend would answer "skipped" to — see services/message-xp-gate.ts.
  initMessageXpGate(api);

  // Slash commands are registered per guild on ready / GuildCreate.

  // Framework commands and components (src/framework, src/modules). The router answers them
  // first; anything it does not own goes to the legacy handlers below.
  const capabilities = new CapabilityCache();
  const tenantCapabilities = new TenantCapabilityCache();
  const router = new FrameworkRouter(new FrameworkRegistry(frameworkModules), {
    tenant: tenantGate(api, config.FRONTEND_URL),
    capabilities: (actorApi) => capabilities.get(actorApi),
    frontendUrl: config.FRONTEND_URL,
    settings: {
      read: (guildId) => getSettingsService(guildId).get(),
      forget: (guildId) => forgetSettingsService(guildId),
    },
    confirmations: new PendingConfirmations(),
  });
  const registryDeps = { api, tenantCapabilities, framework: frameworkCommands() };
  // The events module reaches threads, cards and voice channels through each guild's poller.
  setEventsRuntime(eventsRuntimeAdapter);

  // Message Content is a privileged intent that must be enabled in the Discord Developer Portal.
  // GuildVoiceStates is unprivileged and required to see who is in event voice channels.
  // Without it the live empty-channel auto-stop treats every channel as empty and deletes
  // the Mass voice as soon as Start flips the event to live.
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildVoiceStates,
    ],
  });

  // ── Interaction handler ──────────────────────────────────────────────────
  /**
   * The guild client for a button, menu or form, or null when the interaction was answered here
   * (outside a server, an unregistered server, or a failed registration lookup).
   */
  const componentGuildApi = async (
    interaction: ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction,
  ): Promise<ApiClient | null> => {
    if (!interaction.guildId) return null;
    try {
      return await requireRegisteredTenant(interaction, api);
    } catch (err) {
      console.error(`[Bot] Registration check failed for ${interaction.customId}:`, err);
      await safeErrorReply(interaction, {
        embeds: [
          createResponseEmbed(
            "error",
            "Server check failed",
            "The bot could not confirm this server's registration. Try again in a few seconds.",
            "BOT SYSTEM",
          ),
        ],
        flags: ["Ephemeral"],
      });
      return null;
    }
  };

  const dispatchInteraction = async (interaction: Interaction): Promise<void> => {
    if (interaction.isMessageContextMenuCommand()) {
      const command = messageCommands.get(interaction.commandName);
      if (!command) {
        await interaction.reply({
          embeds: [
            createResponseEmbed(
              "warning",
              "Unknown Command",
              "Message action not recognized by bot system.",
              "COMMAND ERROR",
            ),
          ],
          flags: ["Ephemeral"],
        });
        return;
      }
      try {
        await executeMessageContextCommand(interaction, api, command);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "An unexpected error occurred.";
        console.error(`[Bot] Error in message action "${interaction.commandName}":`, err);
        await safeErrorReply(interaction, {
          embeds: [
            createResponseEmbed("error", "Command Error", message, "COMMAND FAILED"),
          ],
          flags: ["Ephemeral"],
        });
      }
      return;
    }

    // Slash commands
    if (interaction.isChatInputCommand()) {
      const command = commands.get(interaction.commandName);
      if (!command) {
        console.warn(`[Bot] Unknown command: ${interaction.commandName}`);
        const warnEmbed = createResponseEmbed(
          "warning",
          "Unknown Command",
          "Command not recognized by bot system.",
          "COMMAND ERROR",
        );
        await interaction.reply({ embeds: [warnEmbed], flags: ["Ephemeral"] });
        return;
      }

      try {
        await executeSlashCommand(interaction, api, command);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "An unexpected error occurred.";
        console.error(`[Bot] Error in /${interaction.commandName}:`, err);

        const errEmbed = createResponseEmbed(
          "error",
          "Command Error",
          message,
          "COMMAND FAILED",
        );
        const reply = { embeds: [errEmbed], flags: ["Ephemeral"] as any };
        await safeErrorReply(interaction, reply);
      }
      return;
    }

    // Buttons, menus and forms pass the same registration gate as commands: a card
    // left in a server that is no longer registered answers with the setup link.
    if (interaction.isButton()) {
      const guildApi = await componentGuildApi(interaction);
      if (!guildApi) return;
      await handleButton(interaction, actorApiFor(interaction, guildApi));
      return;
    }

    // Every select menu belongs to a framework module; one the router did not claim is left
    // over from an older build.
    if (interaction.isStringSelectMenu()) {
      await interaction.reply({
        embeds: [
          createResponseEmbed(
            "warning",
            "Menu expired",
            "This menu is no longer active. Open it again from the command.",
            "BOT SYSTEM",
          ),
        ],
        flags: ["Ephemeral"],
      });
      return;
    }

    if (interaction.isModalSubmit()) {
      const guildApi = await componentGuildApi(interaction);
      if (!guildApi) return;
      await handleModal(interaction, actorApiFor(interaction, guildApi));
      return;
    }
  };
  client.on(Events.InteractionCreate, async (interaction) => {
    try {
      if (await router.dispatch(interaction)) return;
    } catch (err) {
      // The router answers its own failures; this only guards against a bug in it.
      console.error("[Bot] Framework dispatch failed:", err);
      return;
    }
    // Embeds carry the tenant's own name. Autocomplete answers no embed and must stay fast.
    const brand =
      interaction.guildId && !interaction.isAutocomplete()
        ? await tenantBrandName(api, interaction.guildId)
        : undefined;
    await withBrandName(brand, () => dispatchInteraction(interaction));
  });

  // One poller per registered tenant guild. Created before the ready handler so
  // GuildCreate can reach it, started once the guild cache is populated.
  const pollers = new PollerManager(client, api, config.POLL_INTERVAL_MS);

  client.on(Events.GuildCreate, (guild) => {
    void registerCommands(guild.id, registryDeps).catch((err: unknown) => {
      console.error(`[Bot] Failed to register commands for ${guild.id}:`, err);
    });
    void pollers.ensure(guild.id).catch((err: unknown) => {
      console.error(`[Bot] Failed to start poller for ${guild.id}:`, err);
    });
  });

  client.on(Events.GuildDelete, (guild) => {
    pollers.forget(guild.id);
    capabilities.forgetGuild(guild.id);
    tenantCapabilities.forget(guild.id);
  });

  // A role change changes what a member may do: drop their cached capabilities.
  client.on(Events.GuildMemberUpdate, (before, after) => {
    const roles = (member: { roles: { cache: { keys(): IterableIterator<string> } } }): string =>
      [...member.roles.cache.keys()].sort().join(",");
    if (before.partial || roles(before) !== roles(after)) {
      capabilities.forgetMember(after.guild.id, after.id);
    }
  });

  client.on(Events.GuildMemberAdd, (member) => {
    const guildId = member.guild.id;
    void (async () => {
      const status = await fetchTenantStatus(api, guildId);
      if (!status.registered) return;

      await assignJoinRole(member, await getSettingsService(guildId).get());

      // Alliance members are normally linked on their home guild first. The
      // backend's link-status endpoint adopts that link into the alliance
      // tenant and assigns the configured alliance/member role. This avoids
      // asking users to identify themselves by IGN (which is not globally
      // unique in Albion).
      if (status.kind === "alliance") {
        const link = await api
          .withGuild(guildId)
          .get<AlbionLinkStatus>("api/albion/link/me", member.id);
        if (link.linked) {
          console.log(
            `[Bot] Synced existing Albion link for ${member.user.tag} in alliance ${guildId}`,
          );
        }
      }
    })()
      .catch((err: unknown) => {
        console.error("[Bot] Member join sync failed:", err);
      });
  });

  // ── Message XP (fire-and-forget; never reply in-channel) ─────────────────
  client.on(Events.MessageCreate, (message) => {
    if (message.author.bot) return;
    if (!message.guild) return;
    if (!message.content) return;

    const guildId = message.guild.id;
    const discordId = message.author.id;
    const channelId = message.channelId;
    const length = message.content.length;

    void (async () => {
      if (!(await isRegisteredTenant(api, guildId))) {
        return;
      }
      // Almost every message in a busy server lands inside its author's own
      // cooldown from their last award — the gate answers that locally,
      // from settings and cooldowns it already knows, instead of paying for
      // a round trip the backend would just answer "skipped" to.
      const gate = getMessageXpGate(guildId);
      if (!(await gate.shouldAward(discordId, channelId, length))) {
        return;
      }
      const body: AwardMessageRequest = {
        discord_id: discordId,
        message_id: message.id,
        channel_id: channelId,
        length,
      };
      const result = await api
        .withGuild(guildId)
        .post<AwardMessageResponse>("api/progression/award/message", body, discordId);
      if (result.awarded) {
        gate.recordAward(discordId);
      }
    })().catch((err: unknown) => {
      console.error("[Bot] Message XP award failed:", err);
    });
  });


  // ── Ready handler ────────────────────────────────────────────────────────
  client.once(Events.ClientReady, (readyClient) => {
    console.log(`✅ Logged in as ${readyClient.user.tag}`);

    for (const guildId of readyClient.guilds.cache.keys()) {
      void registerCommands(guildId, registryDeps).catch((err: unknown) => {
        console.error(`[Bot] Failed to register commands for ${guildId}:`, err);
      });
    }

    // Start one poller per registered tenant guild, then keep re-checking:
    // a guild becomes a tenant on the website, which produces no Discord event.
    void pollers.reconcile().catch((err: unknown) => {
      console.error("[Bot] Initial poller reconciliation failed:", err);
    });
    pollers.start();

    // Graceful shutdown
    const shutdown = (): void => {
      console.log("[Bot] Shutting down…");
      pollers.stop();
      readyClient.destroy();
      process.exit(0);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });

  // ── Login ────────────────────────────────────────────────────────────────
  await loginWithBackoff(client, config.DISCORD_BOT_TOKEN);
}

/**
 * Logs in with retry + backoff instead of letting a failed login crash the
 * process.
 *
 * Discord enforces a daily budget on gateway session starts. A container that
 * `process.exit(1)`s on every failed login gets restarted instantly by
 * Docker's `restart: unless-stopped`, which burns through that budget in a
 * tight loop and locks the bot out for the rest of the day. This retries
 * in-process instead, honoring the "resets at <timestamp>" hint Discord
 * includes in that specific error when present, and falling back to capped
 * exponential backoff otherwise.
 */
async function loginWithBackoff(client: Client, token: string): Promise<void> {
  let attempt = 0;
  for (;;) {
    try {
      await client.login(token);
      return;
    } catch (err) {
      attempt++;
      const message = err instanceof Error ? err.message : String(err);
      const waitMs =
        resolveResetDelayMs(message) ?? Math.min(30_000 * attempt, 5 * 60_000);
      console.error(`[Bot] Login attempt ${attempt} failed: ${message}`);
      console.error(`[Bot] Retrying in ${Math.round(waitMs / 1000)}s…`);
      await sleep(waitMs);
    }
  }
}

/** Parses discord.js's "…resets at 2026-08-12T19:39:07.744Z" hint, if present. */
function resolveResetDelayMs(message: string): number | null {
  const match = message.match(/resets at ([^\s]+)/i);
  if (!match) return null;
  const resetAt = new Date(match[1]).getTime();
  if (Number.isNaN(resetAt)) return null;
  const delta = resetAt - Date.now() + 5_000; // small buffer past the reset
  return Math.max(5_000, delta);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Defense-in-depth: an unhandled promise rejection anywhere in the process
// (e.g. a missed `await`/`.catch()` in a command or handler) would otherwise
// crash the whole bot. Log it and keep running instead.
process.on("unhandledRejection", (reason) => {
  console.error("[Bot] Unhandled rejection:", reason);
});

main().catch((err) => {
  console.error("❌ Fatal error:", err);
  process.exit(1);
});
