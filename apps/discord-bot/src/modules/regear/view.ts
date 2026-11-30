import type { APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import type { DeathView, RegearBudget } from './api.js';

export type Decision = 'approved' | 'rejected';

/** Field ids of the rejection form. */
export const REJECT_FIELDS = { reason: 'reason' } as const;

/** Why a recent death cannot be requested from the picker. */
export type Unavailable = 'pending' | 'approved' | 'rejected' | 'budget';

const MONTH_DAY: Record<string, Intl.DateTimeFormat> = {};

/** `3 dic` / `Dec 3`: select options cannot hold Discord timestamps. Albion runs on UTC. */
function shortDate(locale: string, iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  MONTH_DAY[locale] ??= new Intl.DateTimeFormat(locale === 'it' ? 'it-IT' : 'en-US', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return MONTH_DAY[locale].format(date).replace('.', '');
}

/** What was lost: the signed-up build, or "Death" when the member signed up without one. */
export function deathWhat(t: Translator, death: Pick<DeathView, 'primary_build_name'>): string {
  return death.primary_build_name?.trim() || t('regear.deathWord');
}

function estimateOf(death: Pick<DeathView, 'auto_estimate_total'>): number {
  return Number(death.auto_estimate_total) || 0;
}

// ── Request ─────────────────────────────────────────────────────────────────

/** Lines of deaths that cannot be requested, shown under the picker. */
const MAX_UNAVAILABLE = 10;

export interface RequestInput {
  /** Deaths the member may request now, newest first (at most 25). */
  requestable: readonly DeathView[];
  /** Recent deaths that cannot be requested, with the reason. */
  unavailable: readonly { death: DeathView; reason: Unavailable }[];
  budget: RegearBudget;
  selectId: string;
}

/**
 * `/regear request`: a picker of the member's recent deaths. Discord cannot grey out one option,
 * so the deaths that cannot be requested are listed as lines with their reason instead.
 */
export function requestView(ui: Kit, input: RequestInput): UiMessage {
  const { t } = ui;
  const site = ui.row(ui.openOnSite('/regears/new', t('regear.request.newOnSite')));
  if (input.requestable.length === 0 && input.unavailable.length === 0) {
    return ui.notice('info', {
      title: t('regear.request.emptyTitle'),
      body: t('regear.request.emptyBody'),
      actions: [site],
      icon: false,
    });
  }

  const weekly = input.budget.weekly_balance;
  const bonus = input.budget.bonus_balance;
  const lines = [
    t('regear.request.body'),
    t('regear.request.budget', { left: weekly + bonus, weekly, bonus }),
  ];

  const blocks = [];
  if (input.unavailable.length > 0) {
    const shown = input.unavailable.slice(0, MAX_UNAVAILABLE).map(({ death, reason }) =>
      t('regear.request.unavailableLine', {
        date: ui.ts(death.killed_at, 'd'),
        event: ui.plain(death.event_title, 60),
        reason: t(`regear.request.reason.${reason}`),
      }),
    );
    blocks.push(ui.separator(), ui.text([t('regear.request.unavailable'), ...shown].join('\n')));
  }

  const actions = [];
  if (input.requestable.length > 0) {
    const { shown } = ui.capOptions(input.requestable);
    actions.push(
      ui.selectRow({
        customId: input.selectId,
        placeholder: t('regear.request.placeholder'),
        options: shown.map((death) => {
          const estimate = t('regear.estimate', { amount: ui.silver(estimateOf(death)) });
          return {
            label: ui.truncate(t('regear.death', { date: shortDate(ui.locale, death.killed_at), event: death.event_title.trim() }), 100),
            value: String(death.id),
            description: ui.truncate(
              death.primary_build_name?.trim()
                ? t('regear.request.optionDescription', { build: death.primary_build_name.trim(), amount: ui.silver(estimateOf(death)) })
                : estimate,
              100,
            ),
          };
        }),
      }),
    );
  }
  actions.push(site);

  return ui.card({
    tone: 'brand',
    area: t('regear.area'),
    title: t('regear.request.title'),
    body: lines.join('\n'),
    blocks,
    actions,
  });
}

/** After the request: what, from when, and that the outcome comes by DM. */
export function requestedView(ui: Kit, death: DeathView): UiMessage {
  const { t } = ui;
  return ui.notice('success', {
    title: t('regear.request.doneTitle'),
    body: t('regear.request.doneBody', { what: ui.plain(deathWhat(t, death), 60), date: ui.ts(death.killed_at, 'd') }),
  });
}

// ── Staff: the queue ────────────────────────────────────────────────────────

/** Requests listed with their own buttons; the rest are on the website (components cap). */
export const MAX_LISTED = 5;

export interface ListInput {
  items: readonly DeathView[];
  total: number;
  approveId: (deathId: number) => string;
  rejectId: (deathId: number) => string;
}

/** `/regear list`: the pending requests, each with Approve, Reject and Details. */
export function listView(ui: Kit, input: ListInput): UiMessage {
  const { t } = ui;
  if (input.items.length === 0) {
    return ui.notice('info', { title: t('regear.list.emptyTitle'), body: t('regear.list.emptyBody'), icon: false });
  }
  const shown = input.items.slice(0, MAX_LISTED);
  const blocks = shown.flatMap((death, index) => [
    ...(index > 0 ? [ui.separator({ divider: false })] : []),
    ui.text(
      t('regear.list.line', {
        user: ui.plain(death.player_name, 40),
        what: ui.plain(deathWhat(t, death), 60),
        amount: ui.silver(estimateOf(death)),
        when: ui.ts(death.killed_at, 'R'),
        event: ui.plain(death.event_title, 60),
      }),
    ),
    ui.row(
      ui.button({ label: t('regear.list.approve'), customId: input.approveId(death.id), tone: 'success' }),
      ui.button({ label: t('regear.list.reject'), customId: input.rejectId(death.id), tone: 'danger' }),
      ui.linkButton(t('regear.list.details'), ui.deepLink(`/regears/${death.id}`)),
    ),
  ]);
  const hidden = Math.max(0, input.total - shown.length);
  return ui.card({
    tone: 'warning',
    area: t('regear.area'),
    title: t('regear.list.title', { count: input.total }),
    blocks,
    actions: [ui.row(ui.openOnSite('/regears'))],
    footer: hidden > 0 ? t('regear.list.more', { count: hidden }) : undefined,
  });
}

export function goneView(ui: Kit): UiMessage {
  return ui.notice('info', { title: ui.t('regear.goneTitle'), body: ui.t('regear.goneBody'), icon: false });
}

// ── Staff: decisions ────────────────────────────────────────────────────────

/** The rejection form: the reason is mandatory and the member reads it. */
export function rejectFormView(ui: Kit, input: { customId: string; id: number }): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(input.customId, t('regear.reject.formTitle', { id: input.id }), [
    ui.textField({
      customId: REJECT_FIELDS.reason,
      label: t('regear.reject.reasonLabel'),
      description: t('regear.reject.reasonHint'),
      paragraph: true,
      minLength: 1,
      maxLength: 500,
    }),
  ]);
}

export function rejectConfirmCopy(t: Translator, id: number): { title: string; body: string; confirmLabel: string } {
  return {
    title: t('regear.reject.confirmTitle', { id }),
    body: t('regear.reject.confirmBody'),
    confirmLabel: t('regear.reject.confirmButton'),
  };
}

export interface DecidedInput {
  death: DeathView;
  decision: Decision;
  /** How the member is named: a mention when we know their Discord id. */
  member: string;
  /** `null` when there was nobody to message (unknown Discord id). */
  dmSent: boolean | null;
}

/** The officer's private answer after Approve or Reject. */
export function decidedView(ui: Kit, input: DecidedInput): UiMessage {
  const { t } = ui;
  const approved = input.decision === 'approved';
  const lines = [
    approved
      ? t('regear.approve.doneBody', { amount: ui.silver(Number(input.death.final_amount) || estimateOf(input.death)), user: input.member })
      : t('regear.reject.doneBody', { id: input.death.id, user: input.member }),
  ];
  if (input.dmSent !== null) lines.push(t(input.dmSent ? 'regear.dmSent' : 'regear.dmFailed'));
  return ui.notice('success', {
    title: t(approved ? 'regear.approve.doneTitle' : 'regear.reject.doneTitle'),
    body: lines.join('\n'),
  });
}

/** The member's DM with the outcome, in the server's language. A rejection is not an error. */
export function decisionDmView(ui: Kit, input: { death: DeathView; decision: Decision }): UiMessage {
  const { t } = ui;
  const { death } = input;
  const what = ui.plain(deathWhat(t, death), 60);
  const date = ui.ts(death.killed_at, 'd');
  if (input.decision === 'approved') {
    return ui.card({
      tone: 'success',
      area: t('regear.area'),
      title: t('regear.dm.approvedTitle'),
      body: t('regear.dm.approvedBody', { what, date, amount: ui.silver(Number(death.final_amount) || estimateOf(death)) }),
    });
  }
  return ui.card({
    tone: 'denied',
    area: t('regear.area'),
    title: t('regear.dm.rejectedTitle'),
    body: t('regear.dm.rejectedBody', { what, date, reason: ui.plain(death.officer_note ?? '', 500) }),
    footer: t('regear.dm.rejectedFooter'),
  });
}
