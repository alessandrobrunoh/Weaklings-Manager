import type { CopyKey } from '../../copy/index.js';
import type { CommandDef, MemberCapabilities } from '../../framework/index.js';
import { moduleName } from '../../framework/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';

/** One runnable entry the member can use, as `/help` lists it. */
export interface HelpItem {
  /** `/warn issue`, or `Apps › Warn` for a context-menu entry. */
  label: string;
  /** The command it belongs to (the select's value). */
  command: string;
  module: string;
  description?: CopyKey;
}

export interface HelpListing {
  items: HelpItem[];
  /** Entries of enabled modules the member cannot use. */
  hidden: number;
}

/**
 * The framework entries a member can use, from the backend's `accessible` flags. Entries of a
 * switched-off module are not counted as hidden: they are not registered at all.
 */
export function helpListing(commands: readonly CommandDef[], caps: MemberCapabilities, ui: Kit): HelpListing {
  const items: HelpItem[] = [];
  let hidden = 0;
  for (const def of commands) {
    const entry = caps.command(def.name, def.kind);
    if (!entry || !entry.enabled) continue;
    if (def.kind !== 'slash') {
      const name = def.nameKey ? ui.t(def.nameKey) : def.name;
      if (entry.accessible) items.push({ label: `Apps › ${name}`, command: `${def.kind}:${def.name}`, module: entry.module });
      else hidden += 1;
      continue;
    }
    const plain = def.entries.get('');
    if (plain) {
      if (entry.accessible) items.push({ label: `/${def.name}`, command: def.name, module: entry.module, description: def.description });
      else hidden += 1;
      continue;
    }
    for (const [path, spec] of def.entries) {
      const sub = entry.subcommands.find((s) => s.name === path);
      if (!sub || !sub.enabled) continue;
      if (sub.accessible) {
        items.push({ label: `/${def.name} ${path}`, command: def.name, module: sub.module ?? entry.module, description: spec.description });
      } else {
        hidden += 1;
      }
    }
  }
  return { items, hidden };
}

function moduleOrder(caps: MemberCapabilities): Map<string, number> {
  return new Map(caps.doc.modules.map((m, index) => [m.key, index]));
}

/** `/help`: the commands grouped by module, a select for details, and the hidden count. */
export function helpOverview(
  ui: Kit,
  input: {
    listing: HelpListing;
    caps: MemberCapabilities;
    roleName: string | null;
    legacyNote: boolean;
    /** Custom id of the "details" select. */
    detailId: string;
  },
): UiMessage {
  const { t } = ui;
  const { listing } = input;
  const order = moduleOrder(input.caps);
  const groups = new Map<string, HelpItem[]>();
  for (const item of listing.items) {
    const list = groups.get(item.module) ?? [];
    list.push(item);
    groups.set(item.module, list);
  }
  const sorted = [...groups.entries()].sort(
    ([a], [b]) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER),
  );

  const blocks = [];
  if (sorted.length === 0) {
    blocks.push(ui.text(t('help.empty')));
  } else {
    blocks.push(ui.separator());
    for (const [module, items] of sorted) {
      blocks.push(ui.text(`**${moduleName(ui, module)}**\n${items.map((i) => `\`${i.label}\``).join(' ')}`));
    }
    blocks.push(ui.separator());
    const commands = [...new Map(listing.items.filter((i) => !i.command.includes(':')).map((i) => [i.command, i])).keys()];
    const { shown } = ui.capOptions(commands);
    if (shown.length > 0) {
      blocks.push(
        ui.selectRow({
          customId: input.detailId,
          placeholder: t('help.detailsPlaceholder'),
          options: shown.map((name) => ({ label: `/${name}`, value: name })),
        }),
      );
    }
  }

  const footer: string[] = [];
  if (listing.hidden > 0) footer.push(t.plural('help.hidden', listing.hidden));
  if (input.legacyNote) footer.push(t('help.legacy'));

  return ui.card({
    tone: 'brand',
    area: t('help.area'),
    title: t('help.title'),
    body: input.roleName ? t('help.introRole', { role: ui.plain(input.roleName, 60) }) : t('help.intro'),
    blocks,
    footer: footer.length > 0 ? footer.join('\n-# ') : undefined,
  });
}

/** Details of one command: the parts the member can use, each with its description. */
export function helpDetailView(ui: Kit, command: string, items: readonly HelpItem[]): UiMessage {
  const { t } = ui;
  const lines = items
    .filter((item) => item.command === command)
    .map((item) => (item.description ? `\`${item.label}\` · ${t(item.description)}` : `\`${item.label}\``));
  return ui.card({
    tone: 'brand',
    area: t('help.area'),
    title: t('help.detailTitle', { command }),
    body: ui.list(lines, t('help.empty')),
    footer: t('help.detailFooter'),
  });
}
