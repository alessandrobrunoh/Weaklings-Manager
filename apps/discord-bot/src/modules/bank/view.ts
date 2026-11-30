import type { APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import { isTransactionStatus, type BalanceSummary, type TransactionStatus, type TransactionView } from './api.js';

export type Decision = 'approved' | 'rejected';

/** Field ids of the withdrawal form. */
export const FORM_FIELDS = { amount: 'amount' } as const;

/** How a member is named on a card: a mention when we know their Discord id (it never pings). */
export function memberLabel(ui: Kit, discordId: string | null, username: string): string {
  return discordId ? ui.mention.user(discordId) : `**${ui.plain(username, 40)}**`;
}

/** `+1,540,000` / `−2.000.000`, in the reader's locale. */
export function signedSilver(ui: Kit, amount: number): string {
  if (amount > 0) return `+${ui.silver(amount)}`;
  if (amount < 0) return `−${ui.silver(-amount)}`;
  return ui.silver(0);
}

export function statusLabel(t: Translator, status: string): string {
  return isTransactionStatus(status) ? t(`bank.status.${status}`) : status;
}

/** What a movement is, as the website names it. */
export function typeLabel(t: Translator, tx: Pick<TransactionView, 'type' | 'amount' | 'split_id'>): string {
  if (tx.type === 'siphoned_settlement') return t('bank.type.siphoned');
  if (Number(tx.amount) < 0) return t('bank.type.clawback');
  switch (tx.type) {
    case 'split_credit':
    case 'split':
      return tx.split_id ? t('bank.type.split', { id: tx.split_id }) : t('bank.type.splitPlain');
    case 'split_donation':
      return t('bank.type.splitDonation');
    case 'regear_credit':
      return t('bank.type.regear');
    case 'manual_adjustment':
      return t('bank.type.manual');
    default:
      return tx.type.replace(/_/g, ' ');
  }
}

// ── Balance ─────────────────────────────────────────────────────────────────

export interface BalanceInput {
  balance: BalanceSummary;
  /** Date of the latest movement, if any. */
  lastMovementAt: string | null;
  /** `null` for the member's own balance. */
  otherDiscordId: string | null;
  /** Custom id of "Withdraw"; `null` hides it (someone else's balance). */
  withdrawId: string | null;
  historyId: string;
}

/** `/bank balance`: what is available, what awaits approval, and the two next steps. */
export function balanceView(ui: Kit, input: BalanceInput): UiMessage {
  const { t } = ui;
  const available = Number(input.balance.pending_total) || 0;
  const requested = Number(input.balance.requested_total) || 0;
  const facts: string[] = [];
  if (requested > 0) facts.push(t('bank.balance.requested', { amount: ui.silver(requested) }));
  facts.push(
    input.lastMovementAt
      ? t('bank.balance.lastMovement', { when: ui.ts(input.lastMovementAt, 'R') })
      : t('bank.balance.noMovement'),
  );
  const lines = [`## ${t('bank.balance.figure', { amount: ui.silver(available) })}`, capitalize(facts.join(' · '))];
  if ((input.balance.unavailable_guilds ?? []).length > 0) lines.push(`-# ${t('bank.balance.incomplete')}`);

  const buttons = [];
  if (input.withdrawId) {
    buttons.push(ui.button({ label: t('bank.balance.withdraw'), customId: input.withdrawId, tone: 'primary', disabled: available <= 0 }));
  }
  buttons.push(ui.button({ label: t('bank.balance.history'), customId: input.historyId }));

  return ui.card({
    tone: 'brand',
    area: t('bank.area'),
    title: input.otherDiscordId ? t('bank.balance.titleOther', { user: ui.mention.user(input.otherDiscordId) }) : t('bank.balance.titleSelf'),
    body: lines.join('\n'),
    actions: [ui.row(...buttons)],
  });
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ── Withdrawal ──────────────────────────────────────────────────────────────

/** The withdrawal form, prefilled with what the member typed (or "all"). */
export function withdrawFormView(ui: Kit, input: { customId: string; value?: string }): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(input.customId, t('bank.withdraw.formTitle'), [
    ui.textField({
      customId: FORM_FIELDS.amount,
      label: t('bank.withdraw.amountLabel'),
      description: t('bank.withdraw.amountHint'),
      placeholder: t('bank.withdraw.amountHint'),
      maxLength: 20,
      ...(input.value ? { value: input.value } : {}),
    }),
  ]);
}

/** After the request: how much, where it goes, and that the outcome comes by DM. */
export function withdrawSentView(ui: Kit, input: { total: number; asked: number | null }): UiMessage {
  const { t } = ui;
  const lines = [t('bank.withdraw.sentBody', { amount: ui.silver(input.total) })];
  if (input.asked !== null && Math.round(input.asked) > Math.round(input.total)) {
    lines.push(t('bank.withdraw.partial', { asked: ui.silver(input.asked), amount: ui.silver(input.total) }));
  }
  return ui.notice('success', { title: t('bank.withdraw.sentTitle'), body: lines.join('\n') });
}

export function withdrawInvalidView(ui: Kit): UiMessage {
  return ui.notice('warning', { title: ui.t('bank.withdraw.invalidTitle'), body: ui.t('bank.withdraw.invalidBody') });
}

export function withdrawEmptyView(ui: Kit): UiMessage {
  return ui.notice('info', { title: ui.t('bank.withdraw.emptyTitle'), body: ui.t('bank.withdraw.emptyBody'), icon: false });
}

export function withdrawNoFitView(ui: Kit, asked: number, smallest: number): UiMessage {
  return ui.notice('warning', {
    title: ui.t('bank.withdraw.noFitTitle', { asked: ui.silver(asked) }),
    body: ui.t('bank.withdraw.noFitBody', { smallest: ui.silver(smallest) }),
  });
}

export function withdrawGuildsView(ui: Kit): UiMessage {
  return ui.notice('warning', {
    title: ui.t('bank.withdraw.guildsTitle'),
    body: ui.t('bank.withdraw.guildsBody'),
    actions: [ui.row(ui.openOnSite('/bank'))],
  });
}

// ── History ─────────────────────────────────────────────────────────────────

export interface HistoryInput {
  otherDiscordId: string | null;
  items: readonly TransactionView[];
  page: number;
  pages: number;
  pageId: (page: number) => string;
}

/** `/bank history` or the "Movements" button: one page of the ledger, newest first. */
export function historyView(ui: Kit, input: HistoryInput): UiMessage {
  const { t } = ui;
  const title = input.otherDiscordId
    ? t('bank.history.titleOther', { user: ui.mention.user(input.otherDiscordId) })
    : t('bank.history.titleSelf');
  if (input.items.length === 0 && input.page <= 1) {
    return ui.notice('info', { title: t('bank.history.emptyTitle'), body: t('bank.history.emptyBody'), icon: false });
  }
  const lines = input.items.map((tx) =>
    t('bank.history.line', {
      date: ui.ts(tx.created_at, 'd'),
      label: typeLabel(t, tx),
      amount: signedSilver(ui, Number(tx.amount) || 0),
      status: statusLabel(t, tx.status),
    }),
  );
  const actions = [];
  if (input.pages > 1) actions.push(ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId }));
  actions.push(ui.row(ui.openOnSite('/bank')));
  return ui.card({ tone: 'brand', area: t('bank.area'), title, body: lines.join('\n'), blocks: [ui.separator()], actions });
}

// ── Staff ───────────────────────────────────────────────────────────────────

/** Requests listed with their own "Review" button; the rest are on the website. */
const MAX_PENDING = 10;

export interface PendingInput {
  items: readonly TransactionView[];
  total: number;
  reviewId: (transactionId: number) => string;
}

/** `/bank pending`: the queue, each request with a "Review" button. */
export function pendingView(ui: Kit, input: PendingInput): UiMessage {
  const { t } = ui;
  if (input.items.length === 0) {
    return ui.notice('info', { title: t('bank.pending.emptyTitle'), body: t('bank.pending.emptyBody'), icon: false });
  }
  const shown = input.items.slice(0, MAX_PENDING);
  const blocks = shown.map((tx) =>
    ui.section(
      t('bank.pending.line', {
        user: ui.plain(tx.to_username, 40),
        amount: ui.silver(Number(tx.amount) || 0),
        when: ui.ts(tx.requested_at ?? tx.created_at, 'R'),
      }),
      ui.button({ label: t('bank.pending.review'), customId: input.reviewId(tx.id) }),
    ),
  );
  const hidden = Math.max(0, input.total - shown.length);
  const actions = [ui.row(ui.openOnSite('/admin/withdrawals'))];
  return ui.card({
    tone: 'warning',
    area: t('bank.area'),
    title: t.plural('bank.pending.title', input.total),
    blocks,
    actions,
    footer: hidden > 0 ? t('bank.pending.more', { count: hidden }) : undefined,
  });
}

export function pendingGoneView(ui: Kit): UiMessage {
  return ui.notice('info', { title: ui.t('bank.pending.goneTitle'), body: ui.t('bank.pending.goneBody'), icon: false });
}

export interface ReviewInput {
  tx: TransactionView;
  member: string;
  approveId: string;
  rejectId: string;
}

/** A request with Approve and Reject, opened privately from `/bank pending`. */
export function reviewView(ui: Kit, input: ReviewInput): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'warning',
    area: t('bank.area'),
    headerExtra: [t('bank.review.header', { id: input.tx.id })],
    title: t('bank.review.title', { user: input.member }),
    body: t('bank.review.body', {
      amount: ui.silver(Number(input.tx.amount) || 0),
      when: ui.ts(input.tx.requested_at ?? input.tx.created_at, 'R'),
    }),
    actions: [
      ui.row(
        ui.button({ label: t('bank.review.approve'), customId: input.approveId, tone: 'success' }),
        ui.button({ label: t('bank.review.reject'), customId: input.rejectId, tone: 'danger' }),
        ui.linkButton(t('bank.review.profile'), ui.deepLink(`/users/${input.tx.to_user_id}`)),
      ),
    ],
  });
}

export interface DecidedInput {
  transactionId: number;
  decision: Decision;
  member: string;
  amount: number;
  officerDiscordId: string;
  at: Date | string | number;
}

/**
 * The staff card after Approve or Reject, replacing the request in place: who decided and when.
 * A rejection is a finished decision, not a failure: it takes the denied tone, never the error one.
 */
export function decidedCardView(ui: Kit, input: DecidedInput): UiMessage {
  const { t } = ui;
  const approved = input.decision === 'approved';
  return ui.card({
    tone: approved ? 'success' : 'denied',
    area: t('bank.area'),
    headerExtra: [t('bank.review.header', { id: input.transactionId })],
    title: t(approved ? 'bank.decided.approvedTitle' : 'bank.decided.rejectedTitle', { user: input.member }),
    body: t(approved ? 'bank.decided.approvedBody' : 'bank.decided.rejectedBody', {
      amount: ui.silver(input.amount),
      officer: ui.mention.user(input.officerDiscordId),
      when: ui.ts(input.at, 't'),
    }),
  });
}

/** The private answer to `/bank approve|reject`. */
export function decidedReplyView(
  ui: Kit,
  input: { transactionId: number; decision: Decision; member: string; amount: number; dmSent: boolean | null },
): UiMessage {
  const { t } = ui;
  const lines = [t('bank.decided.replyBody', { amount: ui.silver(input.amount), user: input.member })];
  if (input.dmSent !== null) lines.push(t(input.dmSent ? 'bank.decided.dmSent' : 'bank.decided.dmFailed'));
  return ui.notice('success', {
    title: t(input.decision === 'approved' ? 'bank.decided.replyApproved' : 'bank.decided.replyRejected', { id: input.transactionId }),
    body: lines.join('\n'),
  });
}

/** The member's DM with the outcome, in the server's language. */
export function withdrawDmView(ui: Kit, input: { decision: Decision; amount: number; officerDiscordId: string }): UiMessage {
  const { t } = ui;
  const approved = input.decision === 'approved';
  return ui.card({
    tone: approved ? 'success' : 'denied',
    area: t('bank.area'),
    title: t(approved ? 'bank.dm.approvedTitle' : 'bank.dm.rejectedTitle'),
    body: t(approved ? 'bank.dm.approvedBody' : 'bank.dm.rejectedBody', {
      amount: ui.silver(input.amount),
      officer: ui.mention.user(input.officerDiscordId),
    }),
    footer: t('bank.dm.footer'),
  });
}

// ── Movements (staff) ───────────────────────────────────────────────────────

export function txAddedView(ui: Kit, input: { id: number; amount: number; member: string }): UiMessage {
  return ui.notice('success', {
    title: ui.t('bank.tx.add.doneTitle', { id: input.id }),
    body: ui.t('bank.tx.add.doneBody', { amount: signedSilver(ui, input.amount), user: input.member }),
  });
}

export function txUpdatedView(ui: Kit, input: { id: number; amount: number; status: TransactionStatus | string }): UiMessage {
  return ui.notice('success', {
    title: ui.t('bank.tx.edit.doneTitle', { id: input.id }),
    body: ui.t('bank.tx.edit.doneBody', { amount: signedSilver(ui, input.amount), status: statusLabel(ui.t, input.status) }),
  });
}

export function txNothingView(ui: Kit): UiMessage {
  return ui.notice('warning', { title: ui.t('bank.tx.edit.nothingTitle'), body: ui.t('bank.tx.edit.nothingBody') });
}

export function txDeleteConfirmCopy(t: Translator, id: number): { title: string; body: string; confirmLabel: string } {
  return {
    title: t('bank.tx.delete.confirmTitle', { id }),
    body: t('bank.tx.delete.confirmBody'),
    confirmLabel: t('bank.tx.delete.confirmButton'),
  };
}

export function txDeletedView(ui: Kit, id: number): UiMessage {
  return ui.notice('success', { title: ui.t('bank.tx.delete.doneTitle', { id }), body: ui.t('bank.tx.delete.doneBody') });
}

export function txAmountInvalidView(ui: Kit): UiMessage {
  return ui.notice('warning', { title: ui.t('bank.tx.amountInvalidTitle'), body: ui.t('bank.tx.amountInvalidBody') });
}

export function notMemberView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('bank.notMember.title', { user: ui.mention.user(discordId) }),
    body: ui.t('bank.notMember.body'),
  });
}
