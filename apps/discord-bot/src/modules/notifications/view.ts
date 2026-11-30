import type { APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import { BODY_MAX, TITLE_MAX } from './api.js';

/** Field ids of the broadcast form. */
export const FORM_FIELDS = { title: 'title', body: 'body' } as const;

/** The form `/notify broadcast` opens. */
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
  return ui.notice('success', {
    title: ui.t('notifications.broadcast.doneTitle'),
    body: ui.t.plural('notifications.broadcast.doneBody', recipients, { title: ui.plain(title, TITLE_MAX) }),
  });
}

/** The form came back with only spaces in a field. */
export function broadcastEmptyView(ui: Kit): UiMessage {
  return ui.notice('warning', {
    title: ui.t('notifications.broadcast.emptyTitle'),
    body: ui.t('notifications.broadcast.emptyBody'),
  });
}
