import type { APIButtonComponent, APIComponentInContainer, APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import type { DeathView, RegearBudget } from './api.js';

export type Decision = 'approved' | 'rejected';

/** Field ids of the rejection form. */
export const REJECT_FIELDS = { reason: 'reason', details: 'details' } as const;

/** The usual reasons offered in the rejection form; `other` needs the details. */
export const REJECT_REASONS = ['comp', 'build', 'outside', 'other'] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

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

/** `💀 Fallen Keeper · <t:…:d>`: the death a message is about. */
function deathLine(ui: Kit, death: DeathView): string {
  return ui.t('regear.deathLine', { what: ui.plain(deathWhat(ui.t, death), 60), date: ui.ts(death.killed_at, 'd') });
}

// ── Request ─────────────────────────────────────────────────────────────────

/** Deaths that cannot be requested, named on the small line under the picker. */
const MAX_UNAVAILABLE = 10;

export interface RequestInput {
  /** Deaths the member may request now, newest first (at most 25). */
  requestable: readonly DeathView[];
  /** Recent deaths that cannot be requested, with the reason. */
  unavailable: readonly { death: DeathView; reason: Unavailable }[];
  budget: RegearBudget;
  selectId: string;
  /** "⏳ To approve · N", for the staff. */
  queue?: { count: number; id: string };
}

/**
 * `/regear`: a picker of the member's recent deaths. Discord cannot grey out one option, so the
 * deaths that cannot be requested are named on a small line with their reason instead. The staff
 * also get the button to the queue.
 */
export function requestView(ui: Kit, input: RequestInput): UiMessage {
  const { t } = ui;
  const queue = input.queue
    ? ui.button({ label: t('regear.request.queue', { count: input.queue.count }), customId: input.queue.id, tone: 'primary' })
    : null;
  if (input.requestable.length === 0 && input.unavailable.length === 0) {
    return ui.card({
      tone: 'info',
      area: t('regear.area'),
      compact: true,
      title: t('regear.request.emptyTitle'),
      body: t('regear.request.emptyBody'),
      actions: [ui.row(ui.openOnSite('/regears/new', t('regear.request.newOnSite')), ...(queue ? [queue] : []))],
    });
  }

  const weekly = input.budget.weekly_balance;
  const bonus = input.budget.bonus_balance;
  const blocks: APIComponentInContainer[] = [ui.separator()];
  if (input.requestable.length > 0) {
    const { shown } = ui.capOptions(input.requestable);
    blocks.push(
      ui.selectRow({
        customId: input.selectId,
        placeholder: t('regear.request.placeholder'),
        options: shown.map((death) => {
          const date = shortDate(ui.locale, death.killed_at);
          const build = death.primary_build_name?.trim();
          return {
            label: ui.truncate(
              build
                ? t('regear.request.optionBuild', { date, event: death.event_title.trim(), build })
                : t('regear.request.option', { date, event: death.event_title.trim() }),
              100,
            ),
            value: String(death.id),
            description: ui.truncate(t('regear.estimate', { amount: ui.silver(estimateOf(death)) }), 100),
          };
        }),
      }),
    );
  }
  if (input.unavailable.length > 0) {
    const items = input.unavailable.slice(0, MAX_UNAVAILABLE).map(({ death, reason }) =>
      t('regear.request.unavailableItem', {
        date: shortDate(ui.locale, death.killed_at),
        event: ui.plain(death.event_title, 60),
        reason: t(`regear.request.reason.${reason}`),
      }),
    );
    const hidden = input.unavailable.length - items.length;
    if (hidden > 0) items.push(t('regear.request.unavailableMore', { count: hidden }));
    blocks.push(ui.text(`-# ${t('regear.request.unavailable', { items: items.join(' · ') })}`));
  }

  return ui.card({
    tone: 'brand',
    area: t('regear.area'),
    title: t('regear.request.title'),
    titleLevel: 2,
    body: [`### ${t.plural('regear.request.left', weekly + bonus)}`, `-# ${t('regear.request.pools', { weekly, bonus })}`].join('\n'),
    blocks,
    actions: [ui.row(ui.openOnSite('/regears/new', t('regear.request.otherOnSite')), ...(queue ? [queue] : []))],
  });
}

/** After the request: what, from when, and that the outcome comes by DM. */
export function requestedView(ui: Kit, death: DeathView): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'success',
    area: t('regear.area'),
    compact: true,
    title: t('regear.request.doneTitle'),
    body: [deathLine(ui, death), `-# ${t('regear.request.doneBody')}`].join('\n'),
  });
}

// ── Staff: the queue ────────────────────────────────────────────────────────

/** Requests per page of the queue, each with its own buttons (Discord's 40 components). */
export const QUEUE_PAGE_SIZE = 4;

export interface QueueInput {
  items: readonly DeathView[];
  total: number;
  page: number;
  pages: number;
  approveId: (deathId: number) => string;
  rejectId: (deathId: number) => string;
  pageId: (page: number) => string;
}

/** The staff queue: one request per block with Details, Approve and Reject, in pages. */
export function queueView(ui: Kit, input: QueueInput): UiMessage {
  const { t } = ui;
  if (input.items.length === 0) {
    return ui.card({
      tone: 'info',
      area: t('regear.area'),
      compact: true,
      title: t('regear.queue.emptyTitle'),
      body: t('regear.queue.emptyBody'),
      actions: [ui.row(ui.openOnSite('/regears'))],
    });
  }
  const blocks: APIComponentInContainer[] = [ui.separator()];
  input.items.slice(0, QUEUE_PAGE_SIZE).forEach((death, index) => {
    if (index > 0) blocks.push(ui.separator());
    blocks.push(
      ui.section(
        t('regear.queue.line', {
          user: ui.plain(death.player_name, 40),
          what: death.primary_build_name?.trim() ? ` · ${ui.plain(death.primary_build_name, 60)}` : '',
          amount: ui.silver(estimateOf(death)),
          when: ui.ts(death.killed_at, 'R'),
          event: ui.plain(death.event_title, 60),
        }),
        ui.linkButton(t('regear.queue.details'), ui.deepLink(`/regears/${death.id}`)),
      ),
      ui.row(
        ui.button({ label: t('regear.queue.approve'), customId: input.approveId(death.id), tone: 'success' }),
        ui.button({ label: t('regear.queue.reject'), customId: input.rejectId(death.id), tone: 'danger' }),
      ),
    );
  });
  const actions = [];
  if (input.pages > 1) {
    blocks.push(ui.separator());
    actions.push(ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId }));
  }
  return ui.card({
    tone: 'warning',
    area: t('regear.area'),
    headerExtra: [t('regear.queue.state')],
    title: t('regear.queue.title', { count: input.total }),
    titleLevel: 2,
    blocks,
    actions,
  });
}

export function goneView(ui: Kit, nextId?: string): UiMessage {
  return ui.notice('info', {
    title: ui.t('regear.goneTitle'),
    body: ui.t('regear.goneBody'),
    icon: false,
    actions: nextId ? [ui.row(ui.button({ label: ui.t('regear.next'), customId: nextId, tone: 'primary' }))] : undefined,
  });
}

// ── Staff: decisions ────────────────────────────────────────────────────────

/** The rejection form: a usual reason from the select, details for the member to read. */
export function rejectFormView(ui: Kit, input: { customId: string; id: number }): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(input.customId, t('regear.reject.formTitle', { id: input.id }), [
    ui.selectField(t('regear.reject.reasonLabel'), {
      customId: REJECT_FIELDS.reason,
      placeholder: t('regear.reject.reasonLabel'),
      options: REJECT_REASONS.map((reason) => ({ label: t(`regear.reject.reasons.${reason}`), value: reason })),
    }),
    ui.textField({
      customId: REJECT_FIELDS.details,
      label: t('regear.reject.detailsLabel'),
      description: t('regear.reject.detailsHint'),
      paragraph: true,
      required: false,
      maxLength: 400,
    }),
  ]);
}

function asReason(value: string | undefined): RejectReason | null {
  return (REJECT_REASONS as readonly string[]).includes(value ?? '') ? (value as RejectReason) : null;
}

/**
 * The note the member reads: the reason in the server's language, then the details. `null` when
 * there is nothing to say (no reason, or "Other" without details).
 */
export function rejectNote(t: Translator, reasonValue: string | undefined, details: string): string | null {
  const reason = asReason(reasonValue);
  const text = details.trim();
  if (!reason) return text || null;
  if (reason === 'other') return text || null;
  const label = t(`regear.reject.reasons.${reason}`);
  return text ? `${label}: ${text}` : label;
}

export function rejectConfirmCopy(t: Translator, id: number, note: string | null): { title: string; body: string; confirmLabel: string } {
  return {
    title: t('regear.reject.confirmTitle', { id }),
    body: note ? t('regear.reject.confirmBody', { note }) : t('regear.reject.missingBody'),
    confirmLabel: t('regear.reject.confirmButton'),
  };
}

export function rejectMissingView(ui: Kit): UiMessage {
  return ui.notice('warning', { title: ui.t('regear.reject.missingTitle'), body: ui.t('regear.reject.missingBody') });
}

export interface DecidedInput {
  death: DeathView;
  decision: Decision;
  /** How the member is named: a mention when we know their Discord id. */
  member: string;
  /** `null` when there was nobody to message (unknown Discord id). */
  dmSent: boolean | null;
  /** "⏭️ Next": the queue again. */
  nextId: string;
}

/** The officer's private answer after Approve or Reject, with the way to the next request. */
export function decidedView(ui: Kit, input: DecidedInput): UiMessage {
  const { t } = ui;
  const next = ui.row(ui.button({ label: t('regear.next'), customId: input.nextId, tone: 'primary' }));
  if (input.decision === 'approved') {
    const lines = [t('regear.approve.doneBody', { amount: ui.silver(Number(input.death.final_amount) || estimateOf(input.death)), user: input.member })];
    if (input.dmSent !== null) lines.push(`-# ${t(input.dmSent ? 'regear.dmSent' : 'regear.dmFailed')}`);
    return ui.card({
      tone: 'success',
      area: t('regear.area'),
      compact: true,
      title: t('regear.approve.doneTitle'),
      body: lines.join('\n'),
      actions: [next],
    });
  }
  const body =
    input.dmSent === null
      ? t('regear.reject.doneClosed', { user: input.member })
      : t(input.dmSent ? 'regear.reject.doneTold' : 'regear.reject.doneNotTold', { user: input.member });
  return ui.card({
    tone: 'success',
    area: t('regear.area'),
    compact: true,
    title: t('regear.reject.doneTitle', { id: input.death.id }),
    body,
    actions: [next],
  });
}

export interface DmInput {
  death: DeathView;
  decision: Decision;
  /** "💸 Withdraw": the bank page, when the bank module is on. */
  withdrawUrl?: string;
  /** "🎫 Open a ticket": the server's applications panel, when it is configured. */
  ticketUrl?: string;
}

/**
 * The member's DM with the outcome, in the server's language. A rejection is not an error. The
 * buttons are links: a DM has no server, so the bot's own buttons could not tell whose it is.
 */
export function decisionDmView(ui: Kit, input: DmInput): UiMessage {
  const { t } = ui;
  const { death } = input;
  const buttons: APIButtonComponent[] = [];
  if (input.decision === 'approved') {
    if (input.withdrawUrl) buttons.push(ui.linkButton(t('regear.dm.withdraw'), input.withdrawUrl));
    return ui.card({
      tone: 'success',
      area: t('regear.area'),
      title: t('regear.dm.approvedTitle'),
      titleLevel: 2,
      body: [
        `### ${t('regear.dm.approvedAmount', { amount: ui.silver(Number(death.final_amount) || estimateOf(death)) })}`,
        deathLine(ui, death),
      ].join('\n'),
      actions: buttons.length > 0 ? [ui.row(...buttons)] : undefined,
    });
  }
  if (input.ticketUrl) buttons.push(ui.linkButton(t('regear.dm.ticket'), input.ticketUrl));
  return ui.card({
    tone: 'denied',
    area: t('regear.area'),
    title: t('regear.dm.rejectedTitle'),
    titleLevel: 2,
    body: [`### ${t('regear.dm.rejectedReason', { reason: ui.plain(death.officer_note ?? '', 500) })}`, deathLine(ui, death)].join('\n'),
    actions: buttons.length > 0 ? [ui.row(...buttons)] : undefined,
    footer: buttons.length > 0 ? undefined : t('regear.dm.rejectedFooter'),
  });
}
