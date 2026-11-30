import type { APIComponentInContainer, APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import { isSeverity, type WarnEscalationView, type WarnSeverity, type WarnView } from './api.js';

/** The severity in the reader's language (`warning`, `avvertimento`); unknown values as stored. */
export function severityLabel(t: Translator, severity: string): string {
  return isSeverity(severity) ? t(`warn.severity.${severity}`) : severity;
}

function multiplierText(ui: Kit, multiplier: number | null | undefined, until: string | null | undefined): string | null {
  if (multiplier === null || multiplier === undefined || multiplier === 1) return null;
  const value = ui.num(multiplier);
  return until
    ? ui.t('warn.issued.multiplierUntil', { multiplier: value, until: ui.ts(until, 'R') })
    : ui.t('warn.issued.multiplier', { multiplier: value });
}

export interface IssuedInput {
  warnId: number;
  targetDiscordId: string;
  severity: string;
  active: number | null;
  threshold: number | null;
  multiplier?: number | null;
  multiplierUntil?: string | null;
  dmSent: boolean;
}

/** The officer's confirmation after `/warn issue` or the "Warn" form. */
export function issuedView(ui: Kit, input: IssuedInput): UiMessage {
  const { t } = ui;
  const facts = [t('warn.issued.severity', { severity: severityLabel(t, input.severity) })];
  if (input.active !== null) {
    facts.push(
      input.threshold !== null
        ? t('warn.issued.activeOf', { active: input.active, threshold: input.threshold })
        : t('warn.issued.active', { active: input.active }),
    );
  }
  const multiplier = multiplierText(ui, input.multiplier, input.multiplierUntil);
  if (multiplier) facts.push(multiplier);
  return ui.notice('success', {
    title: t('warn.issued.title', { user: ui.mention.user(input.targetDiscordId) }),
    body: [facts.join(' · '), t(input.dmSent ? 'warn.issued.dmSent' : 'warn.issued.dmFailed')].join('\n'),
    footer: t('warn.issued.undo', { id: input.warnId }),
  });
}

export interface DmInput {
  reason: string;
  severity: string;
  active: number | null;
  threshold: number | null;
}

/**
 * The direct message to the warned member, in the server's language. It states what the system
 * does: at the threshold the officers review the case. Nothing happens automatically.
 */
export function warnDmView(ui: Kit, input: DmInput): UiMessage {
  const { t } = ui;
  const lines = [
    t('warn.dm.reason', { reason: ui.plain(input.reason, 500) }),
    t('warn.dm.severity', { severity: severityLabel(t, input.severity) }),
  ];
  if (input.active !== null && input.threshold !== null) {
    lines.push(
      input.active >= input.threshold
        ? t('warn.dm.reached', { threshold: input.threshold })
        : t('warn.dm.activeOf', { active: input.active, threshold: input.threshold }),
    );
  } else if (input.active !== null) {
    lines.push(t('warn.dm.active', { active: input.active }));
  }
  return ui.card({
    tone: 'warning',
    area: t('warn.dm.area'),
    title: t('warn.dm.title'),
    body: lines.join('\n'),
    footer: t('warn.dm.footer'),
  });
}

export interface MemberWarnsInput {
  discordId: string;
  /** Local user id, for the website link. */
  userId: number;
  warns: readonly WarnView[];
  active: number;
  page: number;
  pages: number;
  /** Custom id of the page buttons, when there is more than one page. */
  pageId: (page: number) => string;
  /** Custom id of the revoke select; `null` hides it (no `warns.issue`). */
  revokeId: string | null;
}

function warnLine(ui: Kit, warn: WarnView): string {
  const { t } = ui;
  const vars = {
    id: warn.id,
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

/** `/warn list user:` — the member's warns, newest first, with revoke for officers. */
export function memberWarnsView(ui: Kit, input: MemberWarnsInput): UiMessage {
  const { t } = ui;
  const user = ui.mention.user(input.discordId);
  if (input.warns.length === 0 && input.page <= 1) {
    return ui.notice('info', {
      title: t('warn.member.cleanTitle', { user }),
      body: t('warn.member.cleanBody'),
      icon: false,
    });
  }

  const actions = [];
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
  if (input.pages > 1) actions.push(ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId }));
  actions.push(ui.row(ui.openOnSite(`/users/${input.userId}`)));

  return ui.card({
    tone: 'brand',
    title: t.plural('warn.member.title', input.active, { user }),
    body: input.warns.map((w) => warnLine(ui, w)).join('\n'),
    actions,
  });
}

export interface EscalationsInput {
  escalations: readonly WarnEscalationView[];
  recent: readonly WarnView[];
  /** Custom id of an escalation's "Take charge" button; `null` hides it. */
  ackId: ((escalationId: number) => string) | null;
}

/** Escalations shown with their own buttons; the rest are on the website. */
const MAX_ESCALATIONS = 6;

/** `/warn list` without a member: who reached the threshold, then the latest warns. */
export function escalationsView(ui: Kit, input: EscalationsInput): UiMessage {
  const { t } = ui;
  const blocks: APIComponentInContainer[] = [];
  const shown = input.escalations.slice(0, MAX_ESCALATIONS);
  for (const escalation of shown) {
    const user = escalation.username ? `**${ui.plain(escalation.username, 40)}**` : `#${escalation.user_id}`;
    blocks.push(
      ui.text(t('warn.escalations.line', { user, count: escalation.warn_count_at_time, threshold: escalation.threshold_at_time })),
    );
    const buttons = [];
    if (input.ackId) {
      buttons.push(ui.button({ label: t('warn.escalations.ack'), customId: input.ackId(escalation.id), tone: 'primary' }));
    }
    buttons.push(ui.linkButton(t('warn.escalations.profile'), ui.deepLink(`/users/${escalation.user_id}`)));
    blocks.push(ui.row(...buttons));
  }
  if (input.escalations.length > shown.length) {
    blocks.push(ui.text(`-# ${t('warn.member.more', { shown: shown.length, total: input.escalations.length })}`));
  }

  blocks.push(ui.separator());
  const recent = input.recent.map((w) =>
    t('warn.escalations.recentLine', {
      id: w.id,
      user: w.username ? ui.plain(w.username, 40) : `#${w.user_id}`,
      severity: severityLabel(t, w.severity),
      date: w.created_at ? ui.ts(w.created_at, 'd') : '—',
      reason: ui.plain(w.reason ?? '', 80),
    }),
  );
  blocks.push(ui.text(`${t('warn.escalations.recent')}\n${ui.list(recent, t('warn.escalations.recentEmpty'))}`));
  blocks.push(ui.row(ui.openOnSite('/warns')));

  if (input.escalations.length === 0) {
    return ui.card({ tone: 'info', title: t('warn.escalations.noneTitle'), body: t('warn.escalations.noneBody'), blocks });
  }
  return ui.card({
    tone: 'warning',
    title: `⚠️ ${t.plural('warn.escalations.title', input.escalations.length)}`,
    blocks,
  });
}

export function revokeConfirmCopy(t: Translator, id: number): { title: string; body: string; confirmLabel: string } {
  return {
    title: t('warn.revoked.confirmTitle', { id }),
    body: t('warn.revoked.confirmBody'),
    confirmLabel: t('warn.revoked.confirmButton'),
  };
}

export function revokedView(ui: Kit, id: number): UiMessage {
  return ui.notice('success', { title: ui.t('warn.revoked.doneTitle', { id }), body: ui.t('warn.revoked.doneBody') });
}

export function ackedView(ui: Kit, escalation: Pick<WarnEscalationView, 'username' | 'user_id'>): UiMessage {
  const user = escalation.username ? `**${ui.plain(escalation.username, 40)}**` : `#${escalation.user_id}`;
  return ui.notice('success', { title: ui.t('warn.acked.doneTitle'), body: ui.t('warn.acked.doneBody', { user }) });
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

/** Field ids of the "Warn" form. */
export const FORM_FIELDS = { reason: 'reason', severity: 'severity' } as const;

/** The form behind the "Warn" user menu entry. */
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
      options: severities.map((s) => ({ label: t(`warn.severityChoice.${s}`), value: s, default: s === 'warn' })),
    }),
  ]);
}
