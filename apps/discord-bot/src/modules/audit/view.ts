import type { Kit, UiMessage } from '../../ui/index.js';
import type { AuditEntry } from './api.js';

function code(text: string): string {
  return `\`${text.replace(/`/g, "'").slice(0, 60)}\``;
}

function entryLine(ui: Kit, entry: AuditEntry): string {
  const { t } = ui;
  const parts = [ui.ts(entry.created_at, 'R') || '—', code(entry.action)];
  if (entry.entity_type) {
    parts.push(
      typeof entry.entity_id === 'number'
        ? t('audit.recent.entity', { type: ui.plain(entry.entity_type, 30), id: entry.entity_id })
        : ui.plain(entry.entity_type, 30),
    );
  }
  if (typeof entry.user_id === 'number') parts.push(t('audit.recent.user', { id: entry.user_id }));
  return parts.join(' · ');
}

/** `/audit recent`: the newest audit entries, one line each, and the link to the full log. */
export function auditRecentView(ui: Kit, input: { entries: readonly AuditEntry[]; action: string | null }): UiMessage {
  const { t } = ui;
  const link = ui.row(ui.openOnSite('/audit', t('audit.recent.button')));
  const action = input.action ? ui.plain(input.action, 40) : null;
  if (input.entries.length === 0) {
    return ui.notice('info', {
      title: action ? t('audit.recent.emptyFilteredTitle', { action }) : t('audit.recent.emptyTitle'),
      body: t('audit.recent.emptyBody'),
      icon: false,
      actions: [link],
    });
  }
  return ui.card({
    tone: 'brand',
    title: action ? t('audit.recent.titleFiltered', { action }) : t('audit.recent.title'),
    body: input.entries.map((e) => entryLine(ui, e)).join('\n'),
    actions: [link],
  });
}
