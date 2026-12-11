import type { APIComponentInContainer } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import { gallery, type Kit, type SelectOption, type UiMessage } from '../../ui/index.js';
import type { BuildDetail, CompDetail } from './api.js';
import type { CollageLabels } from './build-image.js';

/**
 * Albion roles as players name them; the same words in Italian and English, so they are not
 * copy.
 */
const ROLE_LABEL: Readonly<Record<string, string>> = {
  tank: 'Tank',
  healer: 'Healer',
  dps: 'DPS',
  support: 'Support',
  brawler: 'Brawler',
  battle_mount: 'Battle mount',
};
const ROLE_ICON: Readonly<Record<string, string>> = {
  tank: '🛡️',
  healer: '💚',
  dps: '⚔️',
  support: '✨',
  brawler: '👊',
  battle_mount: '🐘',
};
const ROLE_ORDER = ['tank', 'healer', 'dps', 'support', 'brawler', 'battle_mount'];

const SLOT_ICON: Readonly<Record<string, string>> = {
  head: '⛑️',
  armor: '🥋',
  shoes: '👢',
  weapon: '🗡️',
  off_hand: '📖',
  cape: '🧣',
  bag: '🎒',
  mount: '🐎',
  food: '🍖',
  potion: '🧪',
};

/** Options of a pick select: Discord's cap. */
const MAX_OPTIONS = 25;

export function roleLabel(role: string): string {
  return ROLE_LABEL[role] ?? role;
}

/** `💚 Healer`. */
export function roleTag(role: string): string {
  const icon = ROLE_ICON[role];
  return icon ? `${icon} ${roleLabel(role)}` : roleLabel(role);
}

function slotLabel(t: Translator, slot: string): string {
  return t.lookup(`comps.slot.${slot}`) ?? slot.replace('_', ' ');
}

/** The collage's tile words in the message's language. */
export function collageLabels(t: Translator): CollageLabels {
  return {
    slot: (slot) => slotLabel(t, slot),
    main: t('comps.build.loadout.main'),
    swap: t('comps.build.loadout.swap'),
  };
}

function itemLines(ui: Kit, build: BuildDetail): string {
  const { t } = ui;
  if (build.items.length === 0) return t('comps.build.noItems');
  const ordered = [...build.items].sort((a, b) => (a.loadout === b.loadout ? 0 : a.loadout === 'main' ? -1 : 1));
  return ordered
    .map((item) => t('comps.build.item', {
      icon: SLOT_ICON[item.slot] ?? '▫️',
      slot: slotLabel(t, item.slot),
      item: ui.plain(item.openalbion_item_name, 60),
    }))
    .join('\n');
}

export interface BuildViewInput {
  build: BuildDetail;
  /** File name of the attached collage; `null` lists the items as text instead. */
  imageName: string | null;
  /** Custom id of "Text version" (beside the collage) or "Image" (under the text); `null` hides it. */
  switchId: string | null;
}

/**
 * A build: `/build` posts it in the channel in the server's language with the item collage;
 * "Text version" and "Image" answer privately with the other form.
 */
export function buildView(ui: Kit, input: BuildViewInput): UiMessage {
  const { t } = ui;
  const { build } = input;
  const role = build.category_name ? `${roleTag(build.role)} · ${ui.plain(build.category_name, 40)}` : roleTag(build.role);
  const creator = `-# ${t('comps.build.createdBy', { creator: ui.plain(build.created_by_username, 40) })}`;
  const site = ui.openOnSite(`/builds/${build.id}`);

  if (input.imageName) {
    const buttons = input.switchId ? [ui.button({ label: t('comps.build.textVersion'), customId: input.switchId }), site] : [site];
    return ui.card({
      tone: 'brand',
      area: t('comps.build.area'),
      title: t('comps.build.title', { name: ui.plain(build.name, 80) }),
      titleLevel: 2,
      body: [`### ${role}`, creator].join('\n'),
      blocks: [gallery([{ url: `attachment://${input.imageName}`, description: t('comps.build.image', { name: ui.truncate(build.name, 200) }) }])],
      actions: [ui.row(...buttons)],
    });
  }

  const buttons = input.switchId ? [ui.button({ label: t('comps.build.imageVersion'), customId: input.switchId }), site] : [site];
  return ui.card({
    tone: 'brand',
    area: t('comps.build.area'),
    title: t('comps.build.title', { name: ui.plain(build.name, 80) }),
    titleLevel: 2,
    body: [`### ${role}`, itemLines(ui, build), creator].join('\n'),
    actions: [ui.row(...buttons)],
  });
}

function sortRoles(roles: Iterable<string>): string[] {
  return [...roles].sort((a, b) => {
    const ia = ROLE_ORDER.indexOf(a);
    const ib = ROLE_ORDER.indexOf(b);
    return (ia === -1 ? ROLE_ORDER.length : ia) - (ib === -1 ? ROLE_ORDER.length : ib);
  });
}

export interface CompViewInput {
  /** Custom id of the "Open a build" select. */
  openBuildId: string;
}

/** `/comp`: how many players per role, which builds fill each role, and a select to open one. */
export function compView(ui: Kit, comp: CompDetail, input: CompViewInput): UiMessage {
  const { t } = ui;
  const name = t('comps.comp.title', { name: ui.plain(comp.name, 80) });
  const creator = `-# ${t('comps.comp.createdBy', { creator: ui.plain(comp.created_by_username, 40) })}`;
  const category = comp.category_name ? ui.plain(comp.category_name, 40) : null;

  if (comp.builds.length === 0) {
    return ui.card({
      tone: 'brand',
      area: t('comps.comp.area'),
      title: name,
      titleLevel: 2,
      body: [`### ${category ? `${t('comps.comp.empty')} · ${category}` : t('comps.comp.empty')}`, creator].join('\n'),
      actions: [ui.row(ui.openOnSite(`/comps/${comp.id}`, t('comps.comp.addOnSite')))],
    });
  }

  const groups = new Map<string, { count: number; builds: string[] }>();
  const options: SelectOption[] = [];
  const seen = new Set<number>();
  for (const entry of comp.builds) {
    const role = entry.build.role;
    const group = groups.get(role) ?? { count: 0, builds: [] };
    group.count += entry.quantity;
    group.builds.push(`${ui.plain(entry.build.name, 40)} ×${entry.quantity}`);
    groups.set(role, group);
    if (!seen.has(entry.build_id) && options.length < MAX_OPTIONS) {
      seen.add(entry.build_id);
      options.push({ label: entry.build.name, value: String(entry.build_id), emoji: ROLE_ICON[role], description: roleLabel(role) });
    }
  }
  const roles = sortRoles(groups.keys());
  const counts = roles.map((role) => `${ROLE_ICON[role] ?? roleLabel(role)} ${groups.get(role)!.count}`).join(' · ');
  const lines = roles.map((role) => ui.truncate(`${ROLE_ICON[role] ?? '▫️'} **${roleLabel(role)}** ${groups.get(role)!.builds.join(', ')}`, 900));
  const players = t.plural('comps.comp.players', comp.total_quantity);

  return ui.card({
    tone: 'brand',
    area: t('comps.comp.area'),
    title: name,
    titleLevel: 2,
    body: [`### ${category ? `${players} · ${category}` : players}`, counts].join('\n'),
    blocks: [
      ui.separator(),
      ui.text(lines.join('\n')),
      ui.selectRow({ customId: input.openBuildId, placeholder: t('comps.comp.openBuild'), options }),
      ui.text(creator),
    ],
  });
}

/** One candidate of a pick select. */
export interface PickOption {
  id: number;
  label: string;
  description?: string;
}

export interface PickInput {
  kind: 'build' | 'comp';
  /** Several matches (`many`) or none, with close names as suggestions (`none`). */
  reason: 'many' | 'none';
  options: readonly PickOption[];
  /** How many matched in all (`many`). */
  total: number;
  /** Custom id of the select. */
  pickId: string;
}

/**
 * A typed name that matched several builds or comps, or none: a select of the candidates (or
 * close names) instead of a list to copy. Without candidates, how to type the name.
 */
export function pickView(ui: Kit, input: PickInput): UiMessage {
  const { t } = ui;
  const area = t(`comps.${input.kind}.area`);
  const shown = input.options.slice(0, MAX_OPTIONS);
  if (shown.length === 0) {
    return ui.card({ tone: 'warning', area, compact: true, title: t(`comps.${input.kind}.notFoundTitle`), body: t('comps.retype') });
  }
  const title = input.reason === 'many'
    ? t.plural(`comps.${input.kind}.manyTitle`, input.total)
    : t(`comps.${input.kind}.notFoundTitle`);
  const body = [input.reason === 'many' ? t('comps.choose') : t('comps.suggest')];
  if (input.reason === 'many' && input.total > shown.length) body.push(`-# ${t('comps.more', { count: input.total - shown.length })}`);
  return ui.card({
    tone: 'warning',
    area,
    compact: true,
    title,
    body: body.join('\n'),
    actions: [
      ui.selectRow({
        customId: input.pickId,
        placeholder: t(`comps.${input.kind}.pick`),
        options: shown.map((o) => ({ label: o.label, value: String(o.id), description: o.description })),
      }),
    ],
  });
}
