import type { APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import { BODY_MAX, TITLE_MAX } from './api.js';

/** Field ids of the broadcast form. */
export const FORM_FIELDS = { title: 'title', body: 'body' } as const;

/** The form `/notify` opens. */
export function broadcastFormView(ui: Kit, customId: string): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(customId, t('notifications.broadcast.formTitle'), [
    ui.textField({
      customId: FORM_FIELDS.title,
      label: t('notifications.broadcast.title'),
      placeholder: t('notifications.broadcast.titlePlaceholder'),
      maxLength: TITLE_MAX,
    }),
    ui.textField({
      customId: FORM_FIELDS.body,
      label: t('notifications.broadcast.body'),
      placeholder: t('notifications.broadcast.bodyPlaceholder'),
      paragraph: true,
      maxLength: BODY_MAX,
    }),
  ]);
}

/** After the form: what was sent and how many members got it. */
export function broadcastSentView(ui: Kit, title: string, recipients: number): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'success',
    area: t('notifications.area'),
    compact: true,
    title: `✅ ${t('notifications.broadcast.doneTitle')}`,
    body: t.plural('notifications.broadcast.doneBody', recipients, { title: ui.plain(title, TITLE_MAX) }),
  });
}

/** The form came back with only spaces in a field; "Rewrite" opens it again. */
export function broadcastEmptyView(ui: Kit, retryId: string): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'warning',
    area: t('notifications.area'),
    compact: true,
    title: `⚠️ ${t('notifications.broadcast.emptyTitle')}`,
    body: t('notifications.broadcast.emptyBody'),
    actions: [ui.row(ui.button({ label: t('notifications.broadcast.retry'), emoji: '✏️', customId: retryId, tone: 'primary' }))],
  });
}
