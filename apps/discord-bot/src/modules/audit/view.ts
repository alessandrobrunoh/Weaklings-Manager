import type { APIModalInteractionResponseCallbackData } from 'discord.js';
import { moduleName } from '../../framework/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import { AREAS, SEARCH_MAX, type AuditArea, type AuditEntry } from './api.js';

/** Field id of the search form. */
export const SEARCH_FIELD = 'search';

/** Custom ids of the panel's controls, from the module's component codecs. */
export interface AuditIds {
  /** The area select. */
  area: string;
  /** The page button for `page`. */
  page: (page: number) => string;
  /** The "Search" button. */
  search: string;
}

const AREA_EMOJI: Readonly<Record<AuditArea, string>> = {
  all: '📜',
  bank: '💰',
  events: '🗓️',
  splits: '🧾',
  regears: '🛡️',
  warns: '⚠️',
  giveaways: '🎁',
  users: '👥',
  roles: '🎭',
  settings: '⚙️',
};

function areaLabel(ui: Kit, area: AuditArea): string {
  switch (area) {
    case 'all':
      return ui.t('audit.areas.all');
    case 'roles':
      return ui.t('audit.areas.roles');
    case 'settings':
      return ui.t('audit.areas.settings');
    default:
      return moduleName(ui, area);
  }
}

function code(text: string): string {
  return `\`${text.replace(/`/g, "'").slice(0, 60)}\``;
}

/** `action` · entity #id · user #id · when. */
function entryLine(ui: Kit, entry: AuditEntry): string {
  const { t } = ui;
  const parts = [code(entry.action)];
  if (entry.entity_type) {
    parts.push(
      typeof entry.entity_id === 'number'
        ? t('audit.recent.entity', { type: ui.plain(entry.entity_type, 30), id: entry.entity_id })
        : ui.plain(entry.entity_type, 30),
    );
  }
  if (typeof entry.user_id === 'number') parts.push(t('audit.recent.user', { id: entry.user_id }));
  parts.push(ui.ts(entry.created_at, 'R') || '—');
  return parts.join(' · ');
}

function areaSelect(ui: Kit, customId: string, current: AuditArea) {
  return ui.selectRow({
    customId,
    placeholder: ui.t('audit.recent.areaPlaceholder'),
    options: AREAS.map((area) => ({
      label: areaLabel(ui, area),
      value: area,
      emoji: AREA_EMOJI[area],
      default: area === current,
    })),
  });
}

function searchButton(ui: Kit, customId: string) {
  return ui.button({ label: ui.t('audit.recent.searchButton'), emoji: '🔎', customId });
}

/**
 * `/audit`: one page of the newest audit entries in the chosen area (and text search), the area
 * select, the pager with Search and the link to the full log.
 */
export function auditListView(
  ui: Kit,
  input: { entries: readonly AuditEntry[]; area: AuditArea; search: string; page: number; pages: number; ids: AuditIds },
): UiMessage {
  const { t } = ui;
  const search = input.search ? ui.plain(input.search, SEARCH_MAX) : null;
  if (input.entries.length === 0) {
    const title = search
      ? t('audit.recent.emptySearchTitle', { search })
      : input.area !== 'all'
        ? t('audit.recent.emptyAreaTitle', { area: areaLabel(ui, input.area) })
        : t('audit.recent.emptyTitle');
    return ui.card({
      tone: 'info',
      area: t('audit.area'),
      compact: true,
      title: `🔎 ${title}`,
      body: search || input.area !== 'all' ? undefined : t('audit.recent.emptyBody'),
      actions: [areaSelect(ui, input.ids.area, input.area), ui.row(searchButton(ui, input.ids.search))],
    });
  }

  const pager = ui.paginator({ page: input.page, pages: input.pages, customId: input.ids.page });
  return ui.card({
    tone: 'brand',
    area: t('audit.area'),
    title: `📜 ${t('audit.recent.title')}`,
    titleLevel: 2,
    body: search ? t('audit.recent.searching', { search }) : undefined,
    blocks: [
      ui.separator(),
      ui.text(input.entries.map((e) => entryLine(ui, e)).join('\n')),
      ui.separator(),
    ],
    actions: [
      areaSelect(ui, input.ids.area, input.area),
      ui.row(...pager.components, searchButton(ui, input.ids.search), ui.openOnSite('/audit', t('audit.recent.button'))),
    ],
  });
}

/** The text search form, opened from the panel's Search button. */
export function auditSearchForm(ui: Kit, customId: string): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(customId, t('audit.search.formTitle'), [
    ui.textField({
      customId: SEARCH_FIELD,
      label: t('audit.search.label'),
      placeholder: t('audit.search.placeholder'),
      maxLength: SEARCH_MAX,
    }),
  ]);
}
