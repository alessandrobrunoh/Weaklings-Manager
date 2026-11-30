import type { APIComponentInContainer } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import { gallery, type Kit, type UiMessage } from '../../ui/index.js';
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
const ROLE_ORDER = ['tank', 'healer', 'dps', 'support', 'brawler', 'battle_mount'];

/** Names listed when a typed name matches several builds or comps. */
const MAX_CHOICES = 15;

export function roleLabel(role: string): string {
  return ROLE_LABEL[role] ?? role;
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

function itemsText(ui: Kit, build: BuildDetail): string {
  const { t } = ui;
  if (build.items.length === 0) return t('comps.build.noItems');
  const ordered = [...build.items].sort((a, b) => (a.loadout === b.loadout ? 0 : a.loadout === 'main' ? -1 : 1));
  const lines = ordered.map((item) => t('comps.build.item', { slot: slotLabel(t, item.slot), item: ui.plain(item.openalbion_item_name, 60) }));
  return `${t('comps.build.items')}\n${lines.join('\n')}`;
}

export interface BuildViewInput {
  build: BuildDetail;
  /** File name of the attached collage; `null` lists the items as text instead. */
  imageName: string | null;
}

/** `/build view`: posted in the channel, in the server's language, with the item collage. */
export function buildView(ui: Kit, input: BuildViewInput): UiMessage {
  const { t } = ui;
  const { build } = input;
  const name = ui.plain(build.name, 80);
  const creator = ui.plain(build.created_by_username, 40);
  const meta = build.category_name
    ? t('comps.build.meta', { category: ui.plain(build.category_name, 40), creator })
    : t('comps.build.metaNoCategory', { creator });
  const blocks: APIComponentInContainer[] = input.imageName
    ? [gallery([{ url: `attachment://${input.imageName}`, description: t('comps.build.image', { name: ui.truncate(build.name, 200) }) }])]
    : [ui.text(itemsText(ui, build))];
  return ui.card({
    tone: 'brand',
    area: t('comps.build.area'),
    title: t('comps.build.title', { name, role: roleLabel(build.role) }),
    body: meta,
    blocks,
    actions: [ui.row(ui.openOnSite(`/builds/${build.id}`))],
  });
}

/** `/comp view`: how many players per role and which builds fill each role. */
export function compView(ui: Kit, comp: CompDetail): UiMessage {
  const { t } = ui;
  const groups = new Map<string, { count: number; builds: string[] }>();
  for (const entry of comp.builds) {
    const role = entry.build.role;
    const group = groups.get(role) ?? { count: 0, builds: [] };
    group.count += entry.quantity;
    group.builds.push(`${ui.plain(entry.build.name, 40)} ×${entry.quantity}`);
    groups.set(role, group);
  }
  const roles = [...groups.keys()].sort((a, b) => {
    const ia = ROLE_ORDER.indexOf(a);
    const ib = ROLE_ORDER.indexOf(b);
    return (ia === -1 ? ROLE_ORDER.length : ia) - (ib === -1 ? ROLE_ORDER.length : ib);
  });
  const counts = roles.map((role) => `**${roleLabel(role)}** ${groups.get(role)!.count}`).join(' · ');
  const builds = roles.map((role) => ui.truncate(`**${roleLabel(role)}** ${groups.get(role)!.builds.join(', ')}`, 900));

  const creator = ui.plain(comp.created_by_username, 40);
  return ui.card({
    tone: 'brand',
    title: t('comps.comp.title', {
      name: ui.plain(comp.name, 80),
      players: t.plural('comps.comp.players', comp.total_quantity),
    }),
    body: counts || t('comps.comp.empty'),
    blocks: builds.length > 0 ? [ui.separator(), ui.text(builds.join('\n'))] : [],
    actions: [ui.row(ui.openOnSite(`/comps/${comp.id}`))],
    footer: comp.category_name
      ? t('comps.comp.meta', { category: ui.plain(comp.category_name, 40), creator })
      : t('comps.comp.metaNoCategory', { creator }),
  });
}

export function notFoundView(ui: Kit, kind: 'build' | 'comp'): UiMessage {
  return ui.notice('warning', { title: ui.t(`comps.${kind}.notFoundTitle`), body: ui.t(`comps.${kind}.notFoundBody`) });
}

/** Several builds or comps share the typed name: list their full names. */
export function ambiguousView(ui: Kit, kind: 'build' | 'comp', names: readonly string[]): UiMessage {
  const { t } = ui;
  const shown = names.slice(0, MAX_CHOICES).map((n) => `• \`${n.replace(/`/g, "'")}\``);
  if (names.length > shown.length) shown.push(t('comps.more', { count: names.length - shown.length }));
  return ui.notice('warning', { title: t(`comps.${kind}.manyTitle`), body: `${t('comps.pick')}\n${shown.join('\n')}` });
}
