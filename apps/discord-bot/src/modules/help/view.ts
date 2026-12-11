import { ApplicationCommandOptionType, SlashCommandSubcommandBuilder, type APIApplicationCommandOption } from 'discord.js';
import type { CopyKey } from '../../copy/index.js';
import type { CommandCapability, CommandDef, CommandEntrySpec, CommandKind, MemberCapabilities } from '../../framework/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';

/**
 * One row of `/help`: a slash command (a panel) or a context-menu entry the member can use.
 * Only the parts of it the member can use are kept in `entries`.
 */
export interface HelpCommand {
  kind: CommandKind;
  name: string;
  /** `/warn`, or `Apps › Warn` for a context-menu entry. */
  label: string;
  module: string;
  description?: CopyKey;
  /** Every part the member can use needs a permission (the backend rule is not `member`). */
  officer: boolean;
  /** Runnable parts the member can use: `''` for a plain command, else subcommand paths. */
  entries: ReadonlyArray<{ path: string; spec: CommandEntrySpec }>;
}

export interface HelpListing {
  /** Slash commands, in the backend's module order. */
  commands: HelpCommand[];
  /** Context-menu entries. */
  menus: HelpCommand[];
  /** Commands and menu entries of enabled modules the member cannot use. */
  hidden: number;
}

/** Decoration only: a command missing here gets {@link DEFAULT_EMOJI}. */
const COMMAND_EMOJI: Readonly<Record<string, string>> = {
  help: '📖',
  me: '🧑',
  member: '🧑',
  albion: '🔗',
  notify: '📢',
  audit: '📜',
  event: '🗓️',
  flash: '⚡',
  join: '✅',
  leave: '❌',
  build: '🧩',
  comp: '🧩',
  split: '🧾',
  bank: '💰',
  regear: '🛡️',
  warn: '⚠️',
  xp: '✨',
  rank: '🏅',
  leaderboard: '🏆',
  battle: '⚔️',
  intel: '📊',
  giveaway: '🎁',
  admin: '📝',
};
const DEFAULT_EMOJI = '▫️';
const MENU_EMOJI = '🖱️';

export function commandEmoji(name: string): string {
  return COMMAND_EMOJI[name] ?? DEFAULT_EMOJI;
}

/**
 * The framework commands a member can use, read from the backend's `accessible` flags (the
 * catalogue decides, never the bot's own rules):
 * - a plain bot command uses the command's flag; for a container the backend sets it when some
 *   subcommand is accessible, so a command the catalogue still lists with subcommands works too;
 * - a bot command with subcommands keeps the subcommands the backend lists and marks accessible;
 * - a context-menu entry uses its own flag.
 * Entries of a switched-off module are not counted as hidden: they are not registered at all.
 */
export function helpListing(commands: readonly CommandDef[], caps: MemberCapabilities, ui: Kit): HelpListing {
  const listing: HelpListing = { commands: [], menus: [], hidden: 0 };
  const rows: Array<{ row: HelpCommand; order: number; index: number }> = [];
  const order = moduleOrder(caps);
  for (const [index, def] of commands.entries()) {
    const entry = caps.command(def.name, def.kind);
    if (!entry || !entry.enabled) continue;
    const row = helpRow(def, entry, ui);
    if (row === 'disabled') continue;
    if (!row) {
      listing.hidden += 1;
      continue;
    }
    if (row.kind === 'slash') rows.push({ row, order: order.get(row.module) ?? Number.MAX_SAFE_INTEGER, index });
    else listing.menus.push(row);
  }
  rows.sort((a, b) => a.order - b.order || a.index - b.index);
  listing.commands = rows.map((r) => r.row);
  return listing;
}

function helpRow(def: CommandDef, entry: CommandCapability, ui: Kit): HelpCommand | null | 'disabled' {
  const base = { kind: def.kind, name: def.name, module: entry.module };
  if (def.kind !== 'slash') {
    if (!entry.accessible) return null;
    const name = def.nameKey ? ui.t(def.nameKey) : def.name;
    return { ...base, label: `Apps › ${name}`, officer: entry.rule !== 'member', entries: [{ path: '', spec: def.entries.get('')! }] };
  }
  const label = `/${def.name}`;
  const plain = def.entries.get('');
  if (plain) {
    if (!entry.accessible) return null;
    const subs = entry.subcommands.filter((s) => s.accessible);
    const officer = subs.length > 0 ? subs.every((s) => s.rule !== 'member') : entry.rule !== 'member';
    return { ...base, label, description: def.description, officer, entries: [{ path: '', spec: plain }] };
  }
  const entries: Array<{ path: string; spec: CommandEntrySpec }> = [];
  let enabled = 0;
  let officer = true;
  for (const [path, spec] of def.entries) {
    const sub = entry.subcommands.find((s) => s.name === path);
    if (!sub || !sub.enabled) continue;
    enabled += 1;
    if (!sub.accessible) continue;
    entries.push({ path, spec });
    if (sub.rule === 'member') officer = false;
  }
  if (enabled === 0) return 'disabled';
  if (entries.length === 0) return null;
  return { ...base, label, description: def.description, officer, entries };
}

function moduleOrder(caps: MemberCapabilities): Map<string, number> {
  return new Map(caps.doc.modules.map((m, index) => [m.key, index]));
}

/** Menu entries that have no slash command of their module in the listing get their own row. */
function standaloneMenus(listing: HelpListing): HelpCommand[] {
  const modules = new Set(listing.commands.map((c) => c.module));
  return listing.menus.filter((m) => !modules.has(m.module));
}

function rowLine(ui: Kit, command: HelpCommand): string {
  if (command.kind !== 'slash') return `${MENU_EMOJI} **${command.label}**`;
  const head = `${commandEmoji(command.name)} \`${command.label}\``;
  return command.description ? `${head} · ${ui.t(command.description)}` : head;
}

function inlineItem(command: HelpCommand): string {
  return command.kind === 'slash' ? `${commandEmoji(command.name)} \`${command.label}\`` : `${MENU_EMOJI} **${command.label}**`;
}

/**
 * `/help`: one row per panel command the member can use, then the details select and the hidden
 * count. When some commands need a permission, they are listed in two groups, members and the
 * member's role.
 */
export function helpOverview(
  ui: Kit,
  input: {
    listing: HelpListing;
    roleName: string | null;
    /** Custom id of the "details" select. */
    detailId: string;
  },
): UiMessage {
  const { t } = ui;
  const { listing } = input;
  const rows = [...listing.commands, ...standaloneMenus(listing)];
  const blocks = [];
  if (rows.length === 0) {
    blocks.push(ui.separator(), ui.text(t('help.empty')));
  } else {
    blocks.push(ui.separator());
    const officer = rows.filter((r) => r.officer);
    if (officer.length === 0) {
      blocks.push(ui.text(rows.map((r) => rowLine(ui, r)).join('\n')));
    } else {
      const everyone = rows.filter((r) => !r.officer);
      if (everyone.length > 0) blocks.push(ui.text(`**${t('help.membersGroup')}**\n${everyone.map(inlineItem).join(' · ')}`));
      const group = input.roleName ? ui.plain(input.roleName, 60) : t('help.officerGroup');
      blocks.push(ui.text(`**${group}**\n${officer.map(inlineItem).join(' · ')}`));
    }
    blocks.push(ui.separator());
    const { shown } = ui.capOptions(listing.commands);
    if (shown.length > 0) {
      blocks.push(
        ui.selectRow({
          customId: input.detailId,
          placeholder: t('help.detailsPlaceholder'),
          options: shown.map((c) => ({ label: c.label, value: c.name, emoji: commandEmoji(c.name) })),
        }),
      );
    }
  }

  return ui.card({
    tone: 'brand',
    area: t('help.area'),
    title: `📖 ${t('help.title')}`,
    titleLevel: 2,
    body: `-# ${input.roleName ? t('help.introRole', { role: ui.plain(input.roleName, 60) }) : t('help.intro')}`,
    blocks,
    footer: listing.hidden > 0 ? t.plural('help.hidden', listing.hidden) : undefined,
  });
}

/** The options a runnable entry declares, as Discord registers them. */
function entryOptions(spec: CommandEntrySpec): APIApplicationCommandOption[] {
  if (!spec.options) return [];
  const builder = new SlashCommandSubcommandBuilder().setName('x').setDescription('x');
  spec.options(builder);
  return (builder.toJSON().options ?? []) as APIApplicationCommandOption[];
}

function localized(ui: Kit, text: string, map: Partial<Record<string, string | null>> | null | undefined): string {
  return (ui.locale !== 'en' ? map?.[ui.locale] : undefined) ?? text;
}

const OPTION_EMOJI: Partial<Record<ApplicationCommandOptionType, string>> = {
  [ApplicationCommandOptionType.User]: '👤',
  [ApplicationCommandOptionType.Mentionable]: '👤',
  [ApplicationCommandOptionType.Role]: '🎭',
  [ApplicationCommandOptionType.Channel]: '#️⃣',
  [ApplicationCommandOptionType.Attachment]: '📎',
};

const MAX_FORMS = 3;

/**
 * Details of one command, from its registration: how to call it, what each option or
 * subcommand does, and the context-menu entries of the same module. Only the parts the member
 * can use.
 */
export function helpDetailView(ui: Kit, name: string, listing: HelpListing): UiMessage {
  const { t } = ui;
  const command = listing.commands.find((c) => c.name === name);
  const emoji = commandEmoji(name);
  const card = { tone: 'brand' as const, area: t('help.area'), title: `${emoji} /${name}`, titleLevel: 2 as const, footer: t('help.detailFooter') };
  if (!command) return ui.card({ ...card, body: t('help.empty') });

  const forms: string[] = [];
  const lines: string[] = [];
  const plain = command.entries.find((e) => e.path === '');
  if (plain) {
    const options = entryOptions(plain.spec);
    const required = options.filter((o) => 'required' in o && o.required);
    const optionName = (o: APIApplicationCommandOption) => `${localized(ui, o.name, o.name_localizations)}:`;
    if (options.length > 0) forms.push(`\`/${name} ${(required.length > 0 ? required : options).map(optionName).join(' ')}\``);
    if (required.length === 0) forms.push(`\`/${name}\``);
    if (command.description) lines.push(`📋 ${t(command.description)}`);
    for (const option of options) {
      const icon = OPTION_EMOJI[option.type] ?? '🔹';
      lines.push(`${icon} **${optionName(option)}** ${localized(ui, option.description, option.description_localizations)}`);
    }
  } else {
    for (const { path, spec } of command.entries) {
      forms.push(`\`/${name} ${path}\``);
      const description = spec.description ?? command.description;
      lines.push(description ? `▸ \`/${name} ${path}\` · ${t(description)}` : `▸ \`/${name} ${path}\``);
    }
  }
  for (const menu of listing.menus.filter((m) => m.module === command.module)) {
    lines.push(`${MENU_EMOJI} **${menu.label}** · ${t(menu.kind === 'user' ? 'help.menuUser' : 'help.menuMessage')}`);
  }

  const shownForms = forms.slice(0, MAX_FORMS).join(' · ') + (forms.length > MAX_FORMS ? ' · …' : '');
  return ui.card({
    ...card,
    body: shownForms ? `### ${shownForms}` : undefined,
    blocks: [ui.separator(), ui.text(ui.list(lines, t('help.empty')))],
  });
}
