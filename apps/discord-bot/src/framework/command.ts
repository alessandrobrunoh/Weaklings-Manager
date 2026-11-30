import {
  ApplicationCommandType,
  ContextMenuCommandBuilder,
  SlashCommandBuilder,
  SlashCommandSubcommandBuilder,
  SlashCommandSubcommandGroupBuilder,
  type ApplicationCommandOptionChoiceData,
  type AutocompleteFocusedOption,
  type RESTPostAPIApplicationCommandsJSONBody,
} from 'discord.js';
import { localizations, translator, type CopyKey } from '../copy/index.js';
import type { UiMessage } from '../ui/message.js';
import type { AccessRule } from './access.js';
import type { CommandKind } from './capabilities.js';
import type { BaseCtx, CommandCtx } from './context.js';

/**
 * How the router acknowledges a command before `run`:
 * - `ephemeral` (default): private "thinking…", the returned message replaces it;
 * - `public`: same, visible to the channel;
 * - `modal`: no acknowledgement, `run` must call `ctx.showModal(...)`;
 * - `manual`: no acknowledgement, `run` replies itself (rare).
 */
export type CommandAck = 'ephemeral' | 'public' | 'modal' | 'manual';

/** Copy of a destructive confirmation. */
export interface ConfirmCopy {
  title: string;
  body: string;
  confirmLabel: string;
}

/**
 * Ask for a second click before `run`, expiring after 60 seconds. `'destructive'` uses the
 * generic copy; an object renders action-specific copy ("Revoke warn #57?").
 */
export type ConfirmSpec<A extends unknown[]> =
  | 'destructive'
  | { render(...args: A): ConfirmCopy | Promise<ConfirmCopy> };

/** Context of an autocomplete request: no `ctx.ui`, it only answers choices. */
export interface AutocompleteCtx extends Pick<BaseCtx, 'api' | 'caps' | 't' | 'locale' | 'guildId' | 'user' | 'settings'> {
  readonly focused: AutocompleteFocusedOption;
  readonly options: CommandCtx['options'];
}

/** One runnable entry: a subcommand, a plain command or a context-menu entry. */
export interface CommandEntrySpec {
  /** Description shown by Discord and `/help` (slash only). */
  description?: CopyKey;
  /** Who may run it. Must match the backend catalogue (a test checks). */
  access: AccessRule<undefined>;
  ack?: CommandAck;
  confirm?: ConfirmSpec<[CommandCtx]>;
  /** Title of the denied notice, e.g. "You can't cancel this event". */
  deniedTitle?: CopyKey;
  /**
   * Adds the options with discord.js builders. Use {@link describe} for the localized
   * description and {@link choice} for localized choices.
   */
  options?: (builder: SlashCommandSubcommandBuilder) => unknown;
  /** Answers autocomplete for one of the options. Only runs when access may hold. */
  autocomplete?: (ctx: AutocompleteCtx) => Promise<ApplicationCommandOptionChoiceData[]>;
  /** The handler. Return the message that answers the member. */
  run(ctx: CommandCtx): Promise<UiMessage | void>;
}

export interface CommandDef {
  readonly kind: CommandKind;
  /** Name registered with Discord; must match the catalogue. */
  readonly name: string;
  /** Catalogue module key (`warns`, `events`, …). */
  readonly module: string;
  /** Description of a slash command. */
  readonly description?: CopyKey;
  /** Copy key of a context-menu entry's name (localized in Italian). */
  readonly nameKey?: CopyKey;
  /** Descriptions of subcommand groups. */
  readonly groups: Readonly<Record<string, CopyKey>>;
  /** Runnable entries by path: `issue`, `participant add`, or `''` for a plain command. */
  readonly entries: ReadonlyMap<string, CommandEntrySpec>;
}

const SLASH_NAME = /^[-_a-z0-9]{1,32}$/;

function checkPath(command: string, path: string): void {
  const parts = path.split(' ');
  if (parts.length > 2 || !parts.every((part) => SLASH_NAME.test(part))) {
    throw new Error(`/${command} ${path}: subcommand names are lowercase, one or two words`);
  }
}

/**
 * A slash command with subcommands.
 *
 * @example
 * export const warnCommand = defineCommand({
 *   name: 'warn',
 *   module: 'warns',
 *   description: 'warn.command.description',
 *   subcommands: {
 *     list: { description: 'warn.list.description', access: perm('warns.view'), run: listWarns },
 *     revoke: { description: '…', access: perm('warns.issue'), confirm: { render }, run: revoke },
 *   },
 * });
 */
export function defineCommand(spec: {
  name: string;
  module: string;
  description: CopyKey;
  subcommands: Readonly<Record<string, CommandEntrySpec>>;
  groups?: Readonly<Record<string, CopyKey>>;
}): CommandDef;
/** A slash command without subcommands (`/help`, `/flash`). */
export function defineCommand(spec: {
  name: string;
  module: string;
  description: CopyKey;
} & CommandEntrySpec): CommandDef;
export function defineCommand(
  spec: {
    name: string;
    module: string;
    description: CopyKey;
    subcommands?: Readonly<Record<string, CommandEntrySpec>>;
    groups?: Readonly<Record<string, CopyKey>>;
  } & Partial<CommandEntrySpec>,
): CommandDef {
  if (!SLASH_NAME.test(spec.name)) throw new Error(`/${spec.name}: invalid command name`);
  const entries = new Map<string, CommandEntrySpec>();
  if (spec.subcommands) {
    for (const [path, entry] of Object.entries(spec.subcommands)) {
      checkPath(spec.name, path);
      entries.set(path, entry);
    }
    for (const path of entries.keys()) {
      const group = path.includes(' ') ? path.split(' ')[0] : null;
      if (group && !spec.groups?.[group]) {
        throw new Error(`/${spec.name} ${path}: describe the "${group}" group in groups`);
      }
    }
  } else {
    if (!spec.access || !spec.run) throw new Error(`/${spec.name}: a plain command needs access and run`);
    entries.set('', spec as CommandEntrySpec);
  }
  return {
    kind: 'slash',
    name: spec.name,
    module: spec.module,
    description: spec.description,
    groups: spec.groups ?? {},
    entries,
  };
}

/** An entry of the user context menu (Apps → name). */
export function defineUserMenu(spec: { name: string; nameKey: CopyKey; module: string } & Omit<CommandEntrySpec, 'options' | 'autocomplete' | 'description'>): CommandDef {
  return menu('user', spec);
}

/** An entry of the message context menu (Apps → name). */
export function defineMessageMenu(spec: { name: string; nameKey: CopyKey; module: string } & Omit<CommandEntrySpec, 'options' | 'autocomplete' | 'description'>): CommandDef {
  return menu('message', spec);
}

function menu(
  kind: 'user' | 'message',
  spec: { name: string; nameKey: CopyKey; module: string } & Omit<CommandEntrySpec, 'options' | 'autocomplete' | 'description'>,
): CommandDef {
  if (spec.name.length === 0 || spec.name.length > 32) throw new Error(`menu "${spec.name}": 1–32 characters`);
  return {
    kind,
    name: spec.name,
    module: spec.module,
    nameKey: spec.nameKey,
    groups: {},
    entries: new Map([['', spec]]),
  };
}

/** Sets an option's or subcommand's English description and its Italian localization. */
export function describe<B extends { setDescription(text: string): B; setDescriptionLocalizations(map: Record<string, string>): B }>(
  builder: B,
  key: CopyKey,
): B {
  return builder.setDescription(translator('en')(key)).setDescriptionLocalizations(localizations(key));
}

/** A localized choice for `addChoices(...)`. */
export function choice<V extends string | number>(value: V, key: CopyKey): { name: string; value: V; name_localizations: Record<string, string> } {
  return { name: translator('en')(key), value, name_localizations: localizations(key) };
}

/**
 * The registration JSON of a command. `include(path)` drops subcommands of modules the tenant
 * has switched off; a command left without subcommands is not registered (`null`).
 */
export function buildCommandJson(
  def: CommandDef,
  include: (path: string) => boolean = () => true,
): RESTPostAPIApplicationCommandsJSONBody | null {
  if (def.kind !== 'slash') {
    const builder = new ContextMenuCommandBuilder()
      .setName(def.name)
      .setType(def.kind === 'user' ? ApplicationCommandType.User : ApplicationCommandType.Message);
    if (def.nameKey) builder.setNameLocalizations(localizations(def.nameKey));
    return include('') ? builder.toJSON() : null;
  }

  const builder = describe(new SlashCommandBuilder().setName(def.name), def.description ?? ('help.command.description' as CopyKey));
  const plain = def.entries.get('');
  if (plain) {
    if (!include('')) return null;
    plain.options?.(builder as unknown as SlashCommandSubcommandBuilder);
    return builder.toJSON();
  }

  const groups = new Map<string, SlashCommandSubcommandGroupBuilder>();
  let count = 0;
  for (const [path, entry] of def.entries) {
    if (!include(path)) continue;
    count += 1;
    const [first, second] = path.split(' ');
    const sub = new SlashCommandSubcommandBuilder().setName(second ?? first);
    describe(sub, entry.description ?? def.description ?? ('help.command.description' as CopyKey));
    entry.options?.(sub);
    if (second) {
      let group = groups.get(first);
      if (!group) {
        group = describe(new SlashCommandSubcommandGroupBuilder().setName(first), def.groups[first]);
        groups.set(first, group);
        builder.addSubcommandGroup(group);
      }
      group.addSubcommand(sub);
    } else {
      builder.addSubcommand(sub);
    }
  }
  return count > 0 ? builder.toJSON() : null;
}
