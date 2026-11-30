import type { GuildSettingsView } from './api.js';

/**
 * The application and ticket texts admins edit in Admin → Applications.
 *
 * Every column has a database default, and the admin form had its own defaults, so a stored value
 * does not say whether an admin wrote it. Those factory texts (mixed Italian and English, with the
 * "applicatione" typo) are treated as "not customized": the bot's own copy, in the reader's
 * language, takes their place. Anything else an admin wrote wins.
 */
export type TemplateField =
  | 'discord_applications_panel_title'
  | 'discord_applications_panel_message'
  | 'discord_applications_welcome_title'
  | 'discord_applications_welcome_message'
  | 'discord_applications_status_open_message'
  | 'discord_applications_status_closed_message'
  | 'discord_applications_manage_title'
  | 'discord_applications_manage_message'
  | 'discord_applications_accept_title'
  | 'discord_applications_accept_message'
  | 'discord_applications_decline_title'
  | 'discord_applications_decline_message'
  | 'discord_applications_close_title'
  | 'discord_applications_close_message'
  | 'discord_applications_already_open_title'
  | 'discord_applications_already_open_message'
  | 'discord_applications_closed_title'
  | 'discord_applications_closed_message'
  | 'discord_applications_result_message'
  | 'discord_tickets_welcome_title'
  | 'discord_tickets_welcome_message'
  | 'discord_tickets_closed_title'
  | 'discord_tickets_closed_message';

/** Database defaults (migrations) and the old admin form defaults, per field. */
const FACTORY: Readonly<Record<TemplateField, readonly string[]>> = {
  discord_applications_panel_title: ['Applications'],
  discord_applications_panel_message: ['Clicca il pulsante per creare una application.'],
  discord_applications_welcome_title: ['Benvenuto'],
  discord_applications_welcome_message: ['Di cosa hai bisogno?'],
  discord_applications_status_open_message: ['Le application sono aperte.'],
  discord_applications_status_closed_message: ['Le application sono chiuse.'],
  discord_applications_manage_title: ['Gestione application', 'Gestisci application'],
  discord_applications_manage_message: [
    'Scegli Accept o Decline.',
    'Usa i pulsanti qui sotto per gestire questa application.',
  ],
  discord_applications_accept_title: ['Application accettata'],
  discord_applications_accept_message: ['Application accettata.', 'La tua application è stata accettata.'],
  discord_applications_decline_title: ['Application rifiutata'],
  discord_applications_decline_message: ['Application rifiutata.', 'La tua application è stata rifiutata.'],
  discord_applications_close_title: ['Application chiusa'],
  discord_applications_close_message: ['Application chiusa.', 'Questa application è stata chiusa.'],
  discord_applications_already_open_title: ['Application already open', 'Application già aperta'],
  discord_applications_already_open_message: [
    "Hai già un'applicatione aperta.",
    "Hai già un'applicatione aperta: {channel}.",
    'Hai già un’application aperta.',
  ],
  discord_applications_closed_title: ['Applications closed', 'Application chiuse'],
  discord_applications_closed_message: [
    'Le application sono momentaneamente chiuse.',
    'Le application sono attualmente chiuse.',
  ],
  discord_applications_result_message: ['Application aggiornata.', 'Grazie per aver inviato la tua application.'],
  discord_tickets_welcome_title: ['Ticket di supporto'],
  discord_tickets_welcome_message: ['Descrivi qui il problema: un membro dello staff ti risponderà appena possibile.'],
  discord_tickets_closed_title: ['Ticket chiuso'],
  discord_tickets_closed_message: ['Questo ticket è stato chiuso.'],
};

const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The admin's text for `field`, with `{channel}`, `{user}` and `{status}` filled in, or `null`
 * when the field is empty or still holds a factory default.
 */
export function customText(
  settings: Partial<GuildSettingsView> | null | undefined,
  field: TemplateField,
  vars: Readonly<Record<string, string>> = {},
): string | null {
  const raw = (settings as Record<string, unknown> | null | undefined)?.[field];
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;
  const value = normalize(text);
  if (FACTORY[field].some((factory) => normalize(factory) === value)) return null;
  return text.replace(/\{(channel|user|status)\}/g, (match, name: string) => vars[name] ?? match);
}

/**
 * The role an open/closed announcement pings, when the server set one. The setting is new, so an
 * older backend may not send it: missing, `null` or blank means `@everyone`.
 */
export function statusRoleId(settings: Partial<GuildSettingsView> | null | undefined): string | null {
  const raw = (settings as Record<string, unknown> | null | undefined)?.discord_applications_status_role_id;
  return typeof raw === 'string' && /^\d{1,20}$/.test(raw.trim()) ? raw.trim() : null;
}
