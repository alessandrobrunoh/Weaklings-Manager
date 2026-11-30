import {
  MessageFlags,
  type APIModalInteractionResponseCallbackData,
  type AnySelectMenuInteraction,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Guild,
  type Interaction,
  type Message,
  type MessageComponentInteraction,
  type MessageContextMenuCommandInteraction,
  type ModalSubmitInteraction,
  type RepliableInteraction,
  type UserContextMenuCommandInteraction,
} from 'discord.js';
import type { ActorApi } from '../api/actor-api.js';
import type { GuildSettingsView } from '../api/types.js';
import { resolveLocale, translator, type Locale } from '../copy/index.js';
import { createKit, type Kit } from '../ui/kit.js';
import type { UiMessage } from '../ui/message.js';
import { AccessDeniedError, evaluate, offered, type AccessRule, type OwnerQuery } from './access.js';
import type { CommandKind, MemberCapabilities } from './capabilities.js';
import type { CommandDef, CommandEntrySpec, ConfirmCopy, ConfirmSpec } from './command.js';
import type { ComponentDef } from './component.js';
import { PendingConfirmations, isConfirmCustomId } from './confirm.js';
import type { BaseCtx, ChannelInfo, CommandCtx, CommandOptions, ComponentCtx, MemberLike } from './context.js';
import type { ParamSchema, Params } from './custom-id.js';
import {
  correlationId,
  deniedNotice,
  errorNotice,
  isExpectedFailure,
  moduleDeniedNotice,
  moduleName,
  moduleOffNotice,
} from './errors.js';
import type { FrameworkRegistry } from './registry.js';

/** The tenant an interaction belongs to, once it passed the registration gate. */
export interface TenantScope {
  readonly guildId: string;
  /** Tenant display name for the header line. */
  readonly brand: string;
  /** Language of public messages in this server. */
  readonly publicLocale: Locale;
  /** The member's actor client. */
  actorApi(): ActorApi;
}

export interface FrameworkDeps {
  /**
   * Resolves the tenant of an interaction. When it cannot continue (direct message, server not
   * registered, backend down) it answers the member itself, unless `silent` (autocomplete), and
   * returns `null`.
   */
  tenant(interaction: RepliableInteraction | AutocompleteInteraction, options: { silent: boolean }): Promise<TenantScope | null>;
  /** The member's capabilities (the {@link CapabilityCache} in production). */
  capabilities(api: ActorApi): Promise<MemberCapabilities>;
  /** Website origin for deep links. */
  frontendUrl: string;
  /**
   * The server's Discord configuration as the bot reads it (channel and role ids, message
   * templates). `ctx.settings` reads through it; without it `ctx.settings.read()` rejects.
   */
  settings?: {
    read(guildId: string): Promise<GuildSettingsView>;
    forget(guildId: string): void;
  };
  confirmations?: PendingConfirmations;
  log?: Pick<Console, 'error' | 'warn' | 'info'>;
}

type AnyCommandInteraction =
  | ChatInputCommandInteraction
  | UserContextMenuCommandInteraction
  | MessageContextMenuCommandInteraction;

type AnyComponentInteraction = ButtonInteraction | AnySelectMenuInteraction | ModalSubmitInteraction;

function ephemeral(message: UiMessage): UiMessage & { flags: number } {
  return { ...message, flags: message.flags | MessageFlags.Ephemeral };
}

function displayName(interaction: RepliableInteraction): string {
  const member = interaction.member as { displayName?: string; nick?: string | null } | null;
  return member?.displayName ?? member?.nick ?? interaction.user.globalName ?? interaction.user.username;
}

function highestRoleName(member: unknown): string | null {
  const roles = (member as { roles?: { highest?: { name?: string } } } | null)?.roles;
  const name = roles && typeof roles === 'object' && 'highest' in roles ? roles.highest?.name : undefined;
  return name && name !== '@everyone' ? name : null;
}

function channelInfo(interaction: RepliableInteraction): ChannelInfo | null {
  const id = (interaction as { channelId?: string | null }).channelId;
  if (!id) return null;
  const channel = (
    interaction as { channel?: { isThread?: () => boolean; parentId?: string | null; ownerId?: string | null } | null }
  ).channel;
  const isThread = typeof channel?.isThread === 'function' ? channel.isThread() : false;
  return {
    id,
    isThread,
    parentId: isThread ? (channel?.parentId ?? null) : null,
    ownerId: isThread ? (channel?.ownerId ?? null) : null,
  };
}

function commandKindOf(interaction: Interaction): CommandKind | null {
  if (interaction.isChatInputCommand()) return 'slash';
  if (interaction.isUserContextMenuCommand()) return 'user';
  if (interaction.isMessageContextMenuCommand()) return 'message';
  return null;
}

/** The subcommand path of a slash interaction: `issue`, `participant add`, or `''`. */
export function subcommandPath(options: { getSubcommandGroup(required?: boolean): string | null; getSubcommand(required?: boolean): string | null }): string {
  const group = options.getSubcommandGroup(false);
  const sub = options.getSubcommand(false);
  return [group, sub].filter(Boolean).join(' ');
}

/**
 * Dispatches framework commands and components; anything else is left to the legacy handlers.
 *
 * For every interaction, in this order and before any side effect: tenant registration, the
 * module being switched on, the member seeing the module, the access rule (and the destructive
 * confirmation). Only then is the interaction acknowledged and `run` called with a context whose
 * only backend client acts as the member.
 */
export class FrameworkRouter {
  private readonly confirmations: PendingConfirmations;
  private readonly log: Pick<Console, 'error' | 'warn' | 'info'>;

  constructor(
    private readonly registry: FrameworkRegistry,
    private readonly deps: FrameworkDeps,
  ) {
    this.confirmations = deps.confirmations ?? new PendingConfirmations();
    this.log = deps.log ?? console;
  }

  /** Handles the interaction when it is the framework's; `false` means "try the legacy code". */
  async dispatch(interaction: Interaction): Promise<boolean> {
    if (interaction.isAutocomplete()) {
      const def = this.registry.command(interaction.commandName, 'slash');
      if (!def) return false;
      await this.autocomplete(interaction, def);
      return true;
    }

    const kind = commandKindOf(interaction);
    if (kind) {
      const command = interaction as AnyCommandInteraction;
      const def = this.registry.command(command.commandName, kind);
      if (!def) return false;
      const path = command.isChatInputCommand() ? subcommandPath(command.options) : '';
      const entry = def.entries.get(path);
      if (!entry) return false;
      await this.runCommand(command, def, path, entry);
      return true;
    }

    if (interaction.isMessageComponent() || interaction.isModalSubmit()) {
      const component = interaction as AnyComponentInteraction;
      if (isConfirmCustomId(component.customId)) {
        if (component.isButton()) await this.confirmClicked(component);
        return true;
      }
      const kind = component.isButton() ? 'button' : component.isModalSubmit() ? 'modal' : 'select';
      const found = this.registry.component(component.customId, kind);
      if (!found) return false;
      if (!found.def || !found.params) {
        await this.stale(component);
        return true;
      }
      await this.runComponent(component, found.def, found.params);
      return true;
    }
    return false;
  }

  // ── Commands ──────────────────────────────────────────────────────────────

  private async runCommand(
    interaction: AnyCommandInteraction,
    def: CommandDef,
    path: string,
    entry: CommandEntrySpec,
  ): Promise<void> {
    const label = `${def.kind === 'slash' ? '/' : ''}${def.name}${path ? ` ${path}` : ''}`;
    const prepared = await this.prepare(interaction, label);
    if (!prepared) return;
    const { api, caps, scope, ui } = prepared;
    const options = interaction.isChatInputCommand() ? (interaction.options as CommandOptions) : null;

    try {
      const refusal = await this.gateCommand(def, path, entry, { api, caps, params: undefined, options }, ui);
      if (refusal) {
        await this.send(interaction, ephemeral(refusal));
        return;
      }
    } catch (error) {
      await this.fail(interaction, error, ui, label, 'reply');
      return;
    }

    const ctx = this.commandCtx(interaction, scope, api, caps, options);
    if (entry.confirm) {
      await this.askConfirmation(interaction, ctx, entry.confirm, [ctx], async (button) => {
        const replayed = await this.prepare(button, label, scope);
        if (!replayed) return;
        await button.deferUpdate();
        const again = await this.gateCommand(def, path, entry, { api: replayed.api, caps: replayed.caps, params: undefined, options }, replayed.ui);
        if (again) {
          await button.editReply(again);
          return;
        }
        const replayCtx = this.commandCtx(interaction, scope, replayed.api, replayed.caps, options, button);
        try {
          const result = await entry.run(replayCtx);
          await button.editReply(result ?? replayed.ui.notice('success', { title: replayed.ui.t('common.confirm.doneTitle') }));
        } catch (error) {
          await this.fail(button, error, replayed.ui, label, 'edit');
        }
      });
      return;
    }

    const ack = entry.ack ?? 'ephemeral';
    try {
      if (ack === 'ephemeral' || ack === 'public') {
        await interaction.deferReply(ack === 'ephemeral' ? { flags: MessageFlags.Ephemeral } : {});
      }
      const result = await entry.run(ctx);
      if (result) {
        if (interaction.deferred || interaction.replied) {
          if (ack === 'ephemeral' || ack === 'public') await interaction.editReply(result);
          else await interaction.followUp(ephemeral(result));
        } else {
          await interaction.reply(ephemeral(result));
        }
      } else if (ack === 'ephemeral') {
        // Never leave "thinking…" behind.
        await interaction.editReply(ui.notice('success', { title: ui.t('common.confirm.doneTitle') }));
      } else if (ack === 'public') {
        await interaction.deleteReply();
      }
    } catch (error) {
      await this.fail(interaction, error, ui, label, ack === 'public' ? 'public' : 'auto');
    }
  }

  private async gateCommand(
    def: CommandDef,
    path: string,
    entry: CommandEntrySpec,
    query: OwnerQuery<undefined>,
    ui: Kit,
  ): Promise<UiMessage | null> {
    const { caps } = query;
    const catalogued = caps.command(def.name, def.kind);
    const sub = path ? catalogued?.subcommands.find((s) => s.name === path) : undefined;
    if (!catalogued || (path && !sub)) {
      throw new Error(`${def.kind} command "${def.name} ${path}" is not in the backend catalogue`);
    }
    const moduleKey = sub?.module ?? catalogued.module;
    if (!(sub ? sub.enabled : catalogued.enabled)) return moduleOffNotice(ui, moduleName(ui, moduleKey));
    if (caps.module(moduleKey)?.accessible === false) {
      return moduleDeniedNotice(ui, moduleName(ui, moduleKey), caps.modulePermission(moduleKey));
    }
    const decision = await evaluate(entry.access, query);
    return decision.allowed ? null : deniedNotice(ui, decision, entry.deniedTitle);
  }

  private commandCtx(
    interaction: AnyCommandInteraction,
    scope: TenantScope,
    api: ActorApi,
    caps: MemberCapabilities,
    options: CommandOptions | null,
    respondVia: RepliableInteraction = interaction,
  ): CommandCtx {
    const base = this.baseCtx(respondVia, scope, api, caps, options);
    const targetUser = interaction.isUserContextMenuCommand() ? interaction.targetUser : null;
    return {
      ...base,
      options,
      targetUser,
      targetMember: interaction.isUserContextMenuCommand() ? ((interaction.targetMember as MemberLike | null) ?? null) : null,
      targetMessage: interaction.isMessageContextMenuCommand() ? (interaction.targetMessage as Message) : null,
    };
  }

  /** `ctx.settings` of an autocomplete request (an answer that shows times needs the zone). */
  private settingsFor(guildId: string): BaseCtx['settings'] {
    return {
      read: () => {
        const settings = this.deps.settings;
        if (!settings) return Promise.reject(new Error('server settings are not available here'));
        return settings.read(guildId);
      },
      forget: () => this.deps.settings?.forget(guildId),
    };
  }

  private async autocomplete(interaction: AutocompleteInteraction, def: CommandDef): Promise<void> {
    const entry = def.entries.get(subcommandPath(interaction.options));
    const respond = async (choices: { name: string; value: string | number }[]): Promise<void> => {
      try {
        await interaction.respond(choices.slice(0, 25));
      } catch (error) {
        this.log.warn('[Framework] autocomplete answer failed:', error);
      }
    };
    if (!entry?.autocomplete) return respond([]);
    try {
      const scope = await this.deps.tenant(interaction, { silent: true });
      if (!scope) return respond([]);
      const api = scope.actorApi();
      const caps = await this.deps.capabilities(api);
      if (!offered(entry.access, caps)) return respond([]);
      const choices = await entry.autocomplete({
        api,
        caps,
        t: translator(resolveLocale(interaction.locale)),
        locale: resolveLocale(interaction.locale),
        guildId: scope.guildId,
        user: { id: interaction.user.id, username: interaction.user.username, displayName: interaction.user.globalName ?? interaction.user.username },
        settings: this.settingsFor(scope.guildId),
        focused: interaction.options.getFocused(true),
        options: interaction.options as unknown as CommandOptions,
      });
      await respond(choices);
    } catch (error) {
      this.log.warn(`[Framework] autocomplete for /${def.name} failed:`, error);
      await respond([]);
    }
  }

  // ── Components ────────────────────────────────────────────────────────────

  private async runComponent(
    interaction: AnyComponentInteraction,
    def: ComponentDef<ParamSchema>,
    params: Params<ParamSchema>,
  ): Promise<void> {
    const label = def.id;
    const prepared = await this.prepare(interaction, label);
    if (!prepared) return;
    const { api, caps, scope, ui } = prepared;

    try {
      const refusal = await this.gateComponent(def, { api, caps, params, options: null }, ui);
      if (refusal) {
        await this.send(interaction, ephemeral(refusal));
        return;
      }
    } catch (error) {
      await this.fail(interaction, error, ui, label, 'reply');
      return;
    }

    const ctx = this.componentCtx(interaction, scope, api, caps);
    if (def.confirm) {
      await this.askConfirmation(interaction, ctx, def.confirm, [ctx, params], async (button) => {
        const replayed = await this.prepare(button, label, scope);
        if (!replayed) return;
        await button.deferUpdate();
        const again = await this.gateComponent(def, { api: replayed.api, caps: replayed.caps, params, options: null }, replayed.ui);
        if (again) {
          await button.editReply(again);
          return;
        }
        const replayCtx = this.componentCtx(interaction, scope, replayed.api, replayed.caps, button);
        try {
          const result = await def.run(replayCtx, params);
          await button.editReply(result ?? replayed.ui.notice('success', { title: replayed.ui.t('common.confirm.doneTitle') }));
        } catch (error) {
          await this.fail(button, error, replayed.ui, label, 'edit');
        }
      });
      return;
    }

    try {
      if (def.ackMode === 'update') {
        await (interaction as MessageComponentInteraction).deferUpdate();
      } else if (def.ackMode === 'reply') {
        await interaction.deferReply(def.public ? {} : { flags: MessageFlags.Ephemeral });
      }
      const result = await def.run(ctx, params);
      if (result) {
        if (def.ackMode === 'modal') {
          if (interaction.deferred || interaction.replied) await interaction.followUp(ephemeral(result));
          else await interaction.reply(ephemeral(result));
        } else {
          await interaction.editReply(result);
        }
      } else if (def.ackMode === 'reply') {
        // Never leave "thinking…" behind; an `update` keeps the message as it was.
        if (def.public) await interaction.deleteReply();
        else await interaction.editReply(ui.notice('success', { title: ui.t('common.confirm.doneTitle') }));
      }
    } catch (error) {
      const mode = def.ackMode === 'update' ? 'followUp' : def.public ? 'public' : 'auto';
      await this.fail(interaction, error, ui, label, mode);
    }
  }

  private async gateComponent(
    def: ComponentDef<ParamSchema>,
    query: OwnerQuery<Params<ParamSchema>>,
    ui: Kit,
  ): Promise<UiMessage | null> {
    const module = query.caps.module(def.module);
    if (!module?.enabled) return moduleOffNotice(ui, moduleName(ui, def.module));
    if (module.accessible === false && !def.withoutModuleView) {
      return moduleDeniedNotice(ui, moduleName(ui, def.module), query.caps.modulePermission(def.module));
    }
    const decision = await evaluate(def.access, query);
    return decision.allowed ? null : deniedNotice(ui, decision, def.deniedTitle);
  }

  private componentCtx(
    interaction: AnyComponentInteraction,
    scope: TenantScope,
    api: ActorApi,
    caps: MemberCapabilities,
    respondVia: RepliableInteraction = interaction,
  ): ComponentCtx {
    const base = this.baseCtx(respondVia, scope, api, caps, null);
    const values = interaction.isAnySelectMenu() ? [...interaction.values] : [];
    return {
      ...base,
      values,
      fields: interaction.isModalSubmit() ? interaction.fields : null,
      message: (interaction.message as Message | null | undefined) ?? null,
    };
  }

  private async stale(interaction: AnyComponentInteraction): Promise<void> {
    const ui = this.kit(interaction.locale, '');
    await this.send(
      interaction,
      ephemeral(ui.notice('info', { title: ui.t('common.stale.title'), body: ui.t('common.stale.body') })),
    );
  }

  // ── Confirmation ──────────────────────────────────────────────────────────

  private async askConfirmation<A extends unknown[]>(
    interaction: RepliableInteraction,
    ctx: BaseCtx,
    spec: ConfirmSpec<A>,
    args: A,
    replay: (button: ButtonInteraction) => Promise<void>,
  ): Promise<void> {
    try {
      const copy: ConfirmCopy =
        spec === 'destructive'
          ? {
              title: ctx.t('common.confirm.genericTitle'),
              body: ctx.t('common.confirm.genericBody'),
              confirmLabel: ctx.t('common.confirm.genericButton'),
            }
          : await spec.render(...args);
      const ids = this.confirmations.add(interaction.user.id, replay);
      await interaction.reply(ephemeral(ctx.ui.confirm({ ...copy, ...ids })));
    } catch (error) {
      await this.fail(interaction, error, ctx.ui, 'confirm', 'auto');
    }
  }

  private async confirmClicked(button: ButtonInteraction): Promise<void> {
    const taken = this.confirmations.take(button.customId, button.user.id);
    const ui = this.kit(button.locale, '');
    if (!taken) return;
    try {
      if (taken.kind === 'expired') {
        await button.update(ui.notice('info', { title: ui.t('common.confirm.expiredTitle'), body: ui.t('common.confirm.expiredBody'), icon: false }));
        return;
      }
      if (taken.kind === 'cancel') {
        await button.update(ui.notice('info', { title: ui.t('common.confirm.cancelledTitle'), body: ui.t('common.confirm.cancelledBody'), icon: false }));
        return;
      }
      await taken.replay(button);
    } catch (error) {
      await this.fail(button, error, ui, 'confirm', button.deferred ? 'edit' : 'auto');
    }
  }

  // ── Shared ────────────────────────────────────────────────────────────────

  /** A kit without tenant context (stale ids, confirm buttons): no header line is drawn there. */
  private kit(locale: string | null | undefined, brand: string): Kit {
    return createKit({ brand, t: translator(resolveLocale(locale)), frontendUrl: this.deps.frontendUrl });
  }

  /** Tenant, actor client and capabilities; answers and returns `null` when one is missing. */
  private async prepare(
    interaction: RepliableInteraction,
    label: string,
    knownScope?: TenantScope,
  ): Promise<{ scope: TenantScope; api: ActorApi; caps: MemberCapabilities; ui: Kit } | null> {
    const scope = knownScope ?? (await this.deps.tenant(interaction, { silent: false }));
    if (!scope) return null;
    const ui = this.kit(interaction.locale, scope.brand);
    try {
      const api = scope.actorApi();
      const caps = await this.deps.capabilities(api);
      return { scope, api, caps, ui };
    } catch (error) {
      await this.fail(interaction, error, ui, label, interaction.deferred ? 'edit' : 'auto');
      return null;
    }
  }

  private baseCtx(
    interaction: RepliableInteraction,
    scope: TenantScope,
    api: ActorApi,
    caps: MemberCapabilities,
    options: CommandOptions | null,
  ): BaseCtx {
    const locale = resolveLocale(interaction.locale);
    const t = translator(locale);
    const tPublic = translator(scope.publicLocale);
    const ui = createKit({ brand: scope.brand, t, frontendUrl: this.deps.frontendUrl });
    const uiPublic = createKit({ brand: scope.brand, t: tPublic, frontendUrl: this.deps.frontendUrl });
    const query = (): OwnerQuery<undefined> => ({ api, caps, params: undefined, options });
    return {
      api,
      caps,
      t,
      tPublic,
      locale,
      publicLocale: scope.publicLocale,
      ui,
      uiPublic,
      guildId: scope.guildId,
      brand: scope.brand,
      user: { id: interaction.user.id, username: interaction.user.username, displayName: displayName(interaction) },
      member: (interaction.member as MemberLike | null) ?? null,
      guild: (interaction.guild as Guild | null | undefined) ?? null,
      settings: {
        read: () => {
          const settings = this.deps.settings;
          if (!settings) return Promise.reject(new Error('server settings are not available here'));
          return settings.read(scope.guildId);
        },
        forget: () => this.deps.settings?.forget(scope.guildId),
      },
      channel: channelInfo(interaction),
      roleName: highestRoleName(interaction.member),
      correlationId: correlationId(),
      can: async (rule: AccessRule<undefined>) => (await evaluate(rule, query())).allowed,
      require: async (rule: AccessRule<undefined>) => {
        const decision = await evaluate(rule, query());
        if (!decision.allowed) throw new AccessDeniedError(decision);
      },
      followUp: async (message, opts) => {
        await interaction.followUp(opts?.ephemeral === false ? message : ephemeral(message));
      },
      dm: async (discordUserId, message) => {
        try {
          const user = await interaction.client.users.fetch(discordUserId);
          await user.send(message);
          return true;
        } catch (error) {
          this.log.warn(`[Framework] could not DM user ${discordUserId}:`, error);
          return false;
        }
      },
      showModal: async (modal: APIModalInteractionResponseCallbackData) => {
        if (!('showModal' in interaction) || typeof interaction.showModal !== 'function') {
          throw new Error('this interaction cannot open a modal');
        }
        await interaction.showModal(modal);
      },
    };
  }

  /** First answer to an interaction that is not acknowledged yet, or a private follow-up. */
  private async send(interaction: RepliableInteraction, message: UiMessage): Promise<void> {
    try {
      if (interaction.deferred || interaction.replied) await interaction.followUp(ephemeral(message));
      else await interaction.reply(ephemeral(message));
    } catch (error) {
      this.log.warn('[Framework] could not answer an interaction:', error);
    }
  }

  /**
   * Answers a failure. `edit` replaces the private answer; `followUp` keeps the source message
   * (a card updated in place) and adds a private one; `public` removes a public "thinking…"
   * and answers privately; `auto` picks reply, edit or follow-up from the interaction's state.
   */
  private async fail(
    interaction: RepliableInteraction,
    error: unknown,
    ui: Kit,
    label: string,
    mode: 'auto' | 'edit' | 'followUp' | 'public' | 'reply',
  ): Promise<void> {
    const id = correlationId();
    if (isExpectedFailure(error)) this.log.info(`[Framework] ${id} ${label} refused:`, error);
    else this.log.error(`[Framework] ${id} ${label} failed:`, error);
    const notice = errorNotice(error, ui, id);
    try {
      if (!interaction.deferred && !interaction.replied) {
        await interaction.reply(ephemeral(notice));
      } else if (mode === 'followUp') {
        await interaction.followUp(ephemeral(notice));
      } else if (mode === 'public') {
        await interaction.followUp(ephemeral(notice));
        await interaction.deleteReply().catch(() => undefined);
      } else {
        await interaction.editReply(notice);
      }
    } catch (sendError) {
      this.log.warn(`[Framework] ${id} could not report the failure:`, sendError);
    }
  }
}
