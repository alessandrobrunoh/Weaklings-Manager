import type {
  APIActionRowComponent,
  APIComponentInContainer,
  APIComponentInMessageActionRow,
  APIModalInteractionResponseCallbackData,
} from 'discord.js';
import type { Translator } from '../../copy/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import { isSeverity, type WarnEscalationView, type WarnSeverity, type WarnView } from './api.js';

type ActionRow = APIActionRowComponent<APIComponentInMessageActionRow>;

/** The severity in the reader's language (`warning`, `avvertimento`); unknown values as stored. */
export function severityLabel(t: Translator, severity: string): string {
  return isSeverity(severity) ? t(`warn.severity.${severity}`) : severity;
}

const SEVERITY_ICONS: Readonly<Record<WarnSeverity, string>> = { note: '⚪', warn: '🟡', strike: '🔴' };

/** ⚪ note, 🟡 warning, 🔴 strike; unknown severities read as a note. */
export function severityIcon(severity: string): string {
  return isSeverity(severity) ? SEVERITY_ICONS[severity] : SEVERITY_ICONS.note;
}

function multiplierText(ui: Kit, multiplier: number | null | undefined, until: string | null | undefined): string | null {
  if (multiplier === null || multiplier === undefined || multiplier === 1) return null;
  const value = ui.num(multiplier);
  return until
    ? ui.t('warn.issued.multiplierUntil', { multiplier: value, until: ui.ts(until, 'R') })
    : ui.t('warn.issued.multiplier', { multiplier: value });
}

/** "🧑 Member card": the member's page on the website. */
function memberCardButton(ui: Kit, userId: number) {
  return ui.openOnSite(`/users/${userId}`, ui.t('warn.memberButton'));
}

export interface IssuedInput {
  warnId: number;
  targetDiscordId: string;
  /** Local user id, for the member card link. */
  userId: number;
  severity: string;
  active: number | null;
  threshold: number | null;
  multiplier?: number | null;
  multiplierUntil?: string | null;
  dmSent: boolean;
  /** Custom id of "↩ Revoke"; `null` hides it. */
  revokeId: string | null;
}

/** The officer's confirmation after the "Warn" form, with Revoke right there. */
export function issuedView(ui: Kit, input: IssuedInput): UiMessage {
  const { t } = ui;
  const facts = [ui.mention.user(input.targetDiscordId), `${severityIcon(input.severity)} ${severityLabel(t, input.severity)}`];
  if (input.active !== null) {
    facts.push(
      input.threshold !== null
        ? t('warn.issued.activeOf', { active: input.active, threshold: input.threshold })
        : t('warn.issued.active', { active: input.active }),
    );
  }
  const effects: string[] = [];
  const multiplier = multiplierText(ui, input.multiplier, input.multiplierUntil);
  if (multiplier) effects.push(multiplier);
  effects.push(t(input.dmSent ? 'warn.issued.dmSent' : 'warn.issued.dmFailed'));

  const buttons = [];
  if (input.revokeId) buttons.push(ui.button({ label: t('warn.issued.revoke'), customId: input.revokeId, tone: 'danger' }));
  buttons.push(memberCardButton(ui, input.userId));
  return ui.card({
    tone: 'success',
    area: t('warn.area'),
    compact: true,
    title: t('warn.issued.title', { id: input.warnId }),
    body: [facts.join(' · '), effects.join(' · ')].join('\n'),
    actions: [ui.row(...buttons)],
  });
}

export interface DmInput {
  reason: string;
  severity: string;
  active: number | null;
  threshold: number | null;
  /** Where the server takes tickets (the applications channel), when it is set. */
  ticketUrl?: string | null;
}

/**
 * The direct message to the warned member, in the server's language. It states what the system
 * does: at the threshold the officers review the case. Nothing happens automatically.
 */
export function warnDmView(ui: Kit, input: DmInput): UiMessage {
  const { t } = ui;
  const severity = `${severityIcon(input.severity)} ${isSeverity(input.severity) ? t(`warn.severityChoice.${input.severity}`) : input.severity}`;
  const reached = input.active !== null && input.threshold !== null && input.active >= input.threshold;
  let headline = severity;
  if (input.active !== null && input.threshold !== null) {
    headline = t('warn.dm.severityOf', { severity, active: input.active, threshold: input.threshold });
  } else if (input.active !== null) {
    headline = t('warn.dm.severityActive', { severity, active: input.active });
  }
  const lines = [`### ${headline}`, t('warn.dm.reason', { reason: ui.plain(input.reason, 500) })];
  if (reached) lines.push(t('warn.dm.reached'));
  const footer = !reached && input.threshold !== null ? t('warn.dm.threshold', { threshold: input.threshold }) : undefined;
  return ui.card({
    tone: reached ? 'error' : 'warning',
    area: t('warn.area'),
    title: t('warn.dm.title'),
    titleLevel: 2,
    body: lines.join('\n'),
    footer,
    actions: input.ticketUrl
      ? [ui.row(ui.linkButton(t(reached ? 'warn.dm.ticketReached' : 'warn.dm.ticket'), input.ticketUrl))]
      : [],
  });
}

export interface MemberWarnsInput {
  discordId: string;
  /** Local user id. */
  userId: number;
  warns: readonly WarnView[];
  active: number;
  threshold: number | null;
  page: number;
  pages: number;
  /** Custom id of the page buttons, when there is more than one page. */
  pageId: (page: number) => string;
  /** Custom id of the revoke select; `null` hides it (no `warns.issue`). */
  revokeId: string | null;
  /** Custom id of "⚠️ New warn"; `null` hides it (no `warns.issue`). */
  newId: string | null;
}

function warnLine(ui: Kit, warn: WarnView): string {
  const { t } = ui;
  const vars = {
    id: warn.id,
    icon: severityIcon(warn.severity),
    severity: severityLabel(t, warn.severity),
    date: warn.created_at ? ui.ts(warn.created_at, 'd') : '—',
    reason: ui.plain(warn.reason ?? '', 120),
  };
  if (warn.revoked_at) return t('warn.member.revokedLine', vars);
  const line = t('warn.member.line', vars);
  return warn.multiplier_expires_at
    ? `${line} · ${t('warn.member.expires', { until: ui.ts(warn.multiplier_expires_at, 'R') })}`
    : line;
}

function newWarnButton(ui: Kit, customId: string) {
  return ui.button({ label: ui.t('warn.newButton'), customId, tone: 'primary' });
}

/** `/warn user:`: the member's warns, newest first, with New warn and revoke for officers. */
export function memberWarnsView(ui: Kit, input: MemberWarnsInput): UiMessage {
  const { t } = ui;
  const user = ui.mention.user(input.discordId);
  if (input.warns.length === 0 && input.page <= 1) {
    return ui.card({
      tone: 'info',
      area: t('warn.area'),
      compact: true,
      title: t('warn.member.cleanTitle', { user }),
      body: t('warn.member.cleanBody'),
      actions: input.newId ? [ui.row(newWarnButton(ui, input.newId))] : [],
    });
  }

  const actions: ActionRow[] = [];
  const revocable = input.warns.filter((w) => !w.revoked_at);
  if (input.revokeId && revocable.length > 0) {
    const { shown } = ui.capOptions(revocable);
    actions.push(
      ui.selectRow({
        customId: input.revokeId,
        placeholder: t('warn.member.revokePlaceholder'),
        options: shown.map((w) => ({
          label: t('warn.member.revokeOption', { id: w.id, severity: severityLabel(t, w.severity) }),
          value: String(w.id),
          description: ui.truncate(w.reason ?? '', 90) || undefined,
        })),
      }),
    );
  }
  const buttons = [];
  if (input.newId) buttons.push(newWarnButton(ui, input.newId));
  if (input.pages > 1) buttons.push(...ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId }).components);
  if (buttons.length > 0) actions.push(ui.row(...buttons));

  const status =
    input.threshold !== null
      ? t.plural('warn.member.activeOf', input.active, { threshold: input.threshold })
      : t.plural('warn.member.active', input.active);
  return ui.card({
    tone: 'brand',
    area: t('warn.area'),
    title: t('warn.member.title', { user }),
    titleLevel: 2,
    body: `### ${status}`,
    blocks: [ui.separator(), ui.text(input.warns.map((w) => warnLine(ui, w)).join('\n'))],
    actions,
  });
}

/** `/warn user:` for a member who may issue warns but not read them. */
export function memberIssueOnlyView(ui: Kit, input: { discordId: string; newId: string }): UiMessage {
  return ui.card({
    tone: 'brand',
    area: ui.t('warn.area'),
    compact: true,
    title: ui.t('warn.member.title', { user: ui.mention.user(input.discordId) }),
    body: ui.t('warn.member.issueOnlyBody'),
    actions: [ui.row(newWarnButton(ui, input.newId))],
  });
}

export interface EscalationsInput {
  /** One page of open escalations. */
  escalations: readonly WarnEscalationView[];
  /** Open escalations in all. */
  total: number;
  threshold: number | null;
  recent: readonly WarnView[];
  page: number;
  pages: number;
  pageId: (page: number) => string;
  /** Custom id of an escalation's "Take charge" button; `null` shows the profile link instead. */
  ackId: ((escalationId: number) => string) | null;
  /** Custom id of the revoke select under the latest warns; `null` hides it. */
  revokeId: string | null;
  /** Custom id of the member picker. */
  pickId: string;
}

function escalationName(ui: Kit, escalation: Pick<WarnEscalationView, 'username' | 'user_id'>): string {
  return escalation.username ? ui.plain(escalation.username, 40) : `#${escalation.user_id}`;
}

function memberPicker(ui: Kit, customId: string): ActionRow {
  return ui.row(ui.userSelect({ customId, placeholder: ui.t('warn.pickMember') }));
}

/** `/warn` without a member: who reached the threshold (Take charge), then the latest warns. */
export function escalationsView(ui: Kit, input: EscalationsInput): UiMessage {
  const { t } = ui;
  const threshold = input.threshold ?? input.escalations[0]?.threshold_at_time ?? null;
  if (input.escalations.length === 0 && input.page <= 1) {
    return ui.card({
      tone: 'info',
      area: t('warn.area'),
      compact: true,
      title: t('warn.escalations.noneTitle'),
      body: threshold !== null ? t('warn.escalations.noneBodyOf', { threshold }) : t('warn.escalations.noneBody'),
      actions: [memberPicker(ui, input.pickId), ui.row(ui.openOnSite('/warns'))],
    });
  }

  const blocks: APIComponentInContainer[] = [ui.separator()];
  for (const escalation of input.escalations) {
    const line = t('warn.escalations.line', {
      user: escalationName(ui, escalation),
      count: escalation.warn_count_at_time,
      threshold: escalation.threshold_at_time,
      when: ui.ts(escalation.opened_at, 'R'),
    });
    const accessory = input.ackId
      ? ui.button({ label: t('warn.escalations.ack'), customId: input.ackId(escalation.id), tone: 'primary' })
      : ui.linkButton(t('warn.escalations.profile'), ui.deepLink(`/users/${escalation.user_id}`));
    blocks.push(ui.section(line, accessory));
  }
  if (input.pages > 1) blocks.push(ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId }));

  if (input.recent.length > 0) {
    blocks.push(ui.separator());
    const recent = input.recent.map((w) =>
      t('warn.escalations.recentLine', {
        id: w.id,
        user: w.username ? ui.plain(w.username, 40) : `#${w.user_id}`,
        icon: severityIcon(w.severity),
        severity: severityLabel(t, w.severity),
        date: w.created_at ? ui.ts(w.created_at, 'd') : '—',
        reason: ui.plain(w.reason ?? '', 80),
      }),
    );
    blocks.push(ui.text(`${t('warn.escalations.recent')}\n${recent.join('\n')}`));
    const revocable = input.recent.filter((w) => !w.revoked_at);
    if (input.revokeId && revocable.length > 0) {
      blocks.push(
        ui.selectRow({
          customId: input.revokeId,
          placeholder: t('warn.member.revokePlaceholder'),
          options: ui.capOptions(revocable).shown.map((w) => ({
            label: t('warn.escalations.revokeOption', {
              id: w.id,
              user: w.username ? ui.plain(w.username, 40) : `#${w.user_id}`,
              severity: severityLabel(t, w.severity),
            }),
            value: String(w.id),
            description: ui.truncate(w.reason ?? '', 90) || undefined,
          })),
        }),
      );
    }
  }

  return ui.card({
    tone: 'warning',
    area: t('warn.area'),
    title: t('warn.escalations.title', { count: input.total }),
    titleLevel: 2,
    body: threshold !== null ? `-# ${t('warn.escalations.thresholdLine', { threshold })}` : undefined,
    blocks,
    actions: [memberPicker(ui, input.pickId)],
  });
}

/** `/warn` without a member, for one who may issue but not read warns: pick a member. */
export function pickMemberView(ui: Kit, pickId: string): UiMessage {
  return ui.card({
    tone: 'brand',
    area: ui.t('warn.area'),
    compact: true,
    title: ui.t('warn.escalations.pickTitle'),
    body: ui.t('warn.escalations.pickBody'),
    actions: [memberPicker(ui, pickId)],
  });
}

export function revokeConfirmCopy(t: Translator, id: number): { title: string; body: string; confirmLabel: string } {
  return {
    title: t('warn.revoked.confirmTitle', { id }),
    body: t('warn.revoked.confirmBody'),
    confirmLabel: t('warn.revoked.confirmButton'),
  };
}

export function revokedView(ui: Kit, id: number, userId: number | null): UiMessage {
  return ui.card({
    tone: 'success',
    area: ui.t('warn.area'),
    compact: true,
    title: ui.t('warn.revoked.doneTitle', { id }),
    body: ui.t('warn.revoked.doneBody'),
    actions: userId ? [ui.row(memberCardButton(ui, userId))] : [],
  });
}

export function ackedView(ui: Kit, escalation: Pick<WarnEscalationView, 'username' | 'user_id'>): UiMessage {
  return ui.card({
    tone: 'success',
    area: ui.t('warn.area'),
    compact: true,
    title: ui.t('warn.acked.doneTitle'),
    body: ui.t('warn.acked.doneBody', { user: `**${escalationName(ui, escalation)}**` }),
    actions: [ui.row(memberCardButton(ui, escalation.user_id))],
  });
}

export function alreadyAckedView(ui: Kit): UiMessage {
  return ui.notice('info', { title: ui.t('warn.acked.alreadyTitle'), body: ui.t('warn.acked.alreadyBody') });
}

export function notMemberView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('warn.notMember.title', { user: ui.mention.user(discordId) }),
    body: ui.t('warn.notMember.body'),
  });
}

/** A form value out of range, with "✏️ Fix" to open the form again. */
export function invalidView(ui: Kit, reason: 'multiplier' | 'days', fixId: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('warn.invalid.title'),
    body: ui.t(`warn.invalid.${reason}`),
    actions: [ui.row(ui.button({ label: ui.t('warn.invalid.fix'), customId: fixId, tone: 'primary' }))],
  });
}

/** Field ids of the "Warn" form. */
export const FORM_FIELDS = { reason: 'reason', severity: 'severity', multiplier: 'multiplier', days: 'days' } as const;

/** The "Warn" form, from the user menu and from "⚠️ New warn". */
export function warnFormView(ui: Kit, input: { customId: string; displayName: string }): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  const severities: WarnSeverity[] = ['note', 'warn', 'strike'];
  return ui.modal(input.customId, t('warn.form.title', { user: input.displayName }), [
    ui.textField({
      customId: FORM_FIELDS.reason,
      label: t('warn.form.reason'),
      placeholder: t('warn.form.reasonPlaceholder'),
      paragraph: true,
      maxLength: 500,
    }),
    ui.selectField(t('warn.form.severity'), {
      customId: FORM_FIELDS.severity,
      placeholder: t('warn.form.severity'),
      options: severities.map((s) => ({
        label: t(`warn.severityChoice.${s}`),
        value: s,
        emoji: SEVERITY_ICONS[s],
        default: s === 'warn',
      })),
    }),
    ui.textField({
      customId: FORM_FIELDS.multiplier,
      label: t('warn.form.multiplier'),
      placeholder: t('warn.form.multiplierPlaceholder'),
      required: false,
      maxLength: 5,
    }),
    ui.textField({
      customId: FORM_FIELDS.days,
      label: t('warn.form.days'),
      placeholder: t('warn.form.daysPlaceholder'),
      required: false,
      maxLength: 4,
    }),
  ]);
}

/** A typed multiplier (`0,5`, `0.5`), or `undefined` when empty; `NaN` when it is not a number. */
export function parseFormNumber(raw: string | undefined): number | undefined {
  const value = (raw ?? '').trim().replace(',', '.');
  if (!value) return undefined;
  return /^\d+(\.\d+)?$/.test(value) ? Number(value) : Number.NaN;
}
