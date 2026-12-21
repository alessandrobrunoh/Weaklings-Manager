import type { APIActionRowComponent, APIComponentInContainer, APIComponentInMessageActionRow, APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import type { Kit, Tone, UiMessage } from '../../ui/index.js';
import { TRANSACTION_STATUSES, isTransactionStatus, type BalanceSummary, type TransactionStatus, type TransactionView } from './api.js';

export type Decision = 'approved' | 'rejected';

/** The Movements filter: every status, or one. */
export type HistoryFilter = 'all' | TransactionStatus;
export const HISTORY_FILTERS: readonly HistoryFilter[] = ['all', ...TRANSACTION_STATUSES];

/** Field ids of the withdrawal form. */
export const FORM_FIELDS = { choice: 'choice', amount: 'amount' } as const;

/** Values of the withdrawal form's "How much" select. */
export type WithdrawChoice = 'all' | 'half' | 'other';

/** Field ids of the movement forms (staff). */
export const TX_FIELDS = { amount: 'amount', status: 'status' } as const;

type ActionRow = APIActionRowComponent<APIComponentInMessageActionRow>;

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

const STATUS_ICON: Record<TransactionStatus, string> = {
  pending: '✅',
  requested: '⏳',
  rejected: '✖',
  withdrawn: '💸',
  donated: '🎁',
  expired: '⌛',
};

export function statusIcon(status: string): string {
  return isTransactionStatus(status) ? STATUS_ICON[status] : '•';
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

/** The icon beside a movement: split 🧾, regear 🛡️, clawback ↩, … */
export function typeIcon(tx: Pick<TransactionView, 'type' | 'amount'>): string {
  if (tx.type === 'siphoned_settlement') return '⚡';
  if (Number(tx.amount) < 0) return '↩';
  switch (tx.type) {
    case 'split_credit':
    case 'split':
      return '🧾';
    case 'split_donation':
      return '🎁';
    case 'regear_credit':
      return '🛡️';
    case 'manual_adjustment':
      return '✏️';
    default:
      return '💰';
  }
}

/** A short private card of the bank (`-# ⚔ Bank`): outcomes and follow-ups. */
function short(ui: Kit, tone: Tone, title: string, body?: string, actions?: readonly ActionRow[]): UiMessage {
  return ui.card({ tone, area: ui.t('bank.area'), compact: true, title, body, actions });
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ── Balance (the /bank panel) ───────────────────────────────────────────────

export interface BalanceInput {
  balance: BalanceSummary;
  /** Date of the latest movement, if any. */
  lastMovementAt: string | null;
  /** `null` for the member's own balance. */
  otherDiscordId: string | null;
  /** Custom id of "Withdraw"; `null` hides it (someone else's balance). */
  withdrawId: string | null;
  historyId: string;
  /** The staff queue: its size and the custom id that opens it; `null` hides it. */
  queue: { count: number; id: string } | null;
  /** Custom id of "➕ Movement" (`bank.transactions.create`); `null` hides it. */
  addId: string | null;
}

/**
 * `/bank` and `/me` → Bank: the balance as the title, what awaits approval and the next steps
 * (Withdraw, Movements; for the staff the queue and a new movement).
 */
export function balanceView(ui: Kit, input: BalanceInput): UiMessage {
  const { t } = ui;
  const available = Number(input.balance.pending_total) || 0;
  const requested = Number(input.balance.requested_total) || 0;
  const subtitle = input.otherDiscordId
    ? t('bank.panel.other', { user: ui.mention.user(input.otherDiscordId) })
    : t(available > 0 ? 'bank.panel.available' : 'bank.panel.nothing');
  const facts: string[] = [];
  if (requested > 0) facts.push(t('bank.panel.requested', { amount: ui.silver(requested) }));
  facts.push(
    input.lastMovementAt
      ? t('bank.panel.lastMovement', { when: ui.ts(input.lastMovementAt, 'R') })
      : t('bank.panel.noMovement'),
  );
  const lines = [`### ${subtitle}`, capitalize(facts.join(' · '))];

  const buttons = [];
  if (input.withdrawId) {
    buttons.push(ui.button({ label: t('bank.panel.withdraw'), customId: input.withdrawId, tone: 'success', disabled: available <= 0 }));
  }
  buttons.push(ui.button({ label: t('bank.panel.history'), customId: input.historyId }));
  if (input.queue) {
    buttons.push(ui.button({ label: t('bank.panel.queue', { count: input.queue.count }), customId: input.queue.id, tone: 'primary' }));
  }
  if (input.addId) buttons.push(ui.button({ label: t('bank.panel.add'), customId: input.addId }));

  return ui.card({
    tone: 'brand',
    area: t('bank.area'),
    title: t('bank.panel.figure', { amount: ui.silver(available) }),
    titleLevel: 2,
    body: lines.join('\n'),
    blocks: [ui.separator()],
    actions: [ui.row(...buttons)],
    footer: (input.balance.unavailable_guilds ?? []).length > 0 ? t('bank.panel.incomplete') : undefined,
  });
}

// ── Withdrawal ──────────────────────────────────────────────────────────────

/**
 * The withdrawal form: a quick choice (All, Half, Another amount) and a text field for any other
 * amount. `available` labels the choices with their figures when the balance could be read.
 */
export function withdrawFormView(ui: Kit, input: { customId: string; available: number | null }): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  const available = input.available !== null && input.available > 0 ? input.available : null;
  return ui.modal(input.customId, t('bank.withdraw.formTitle'), [
    ui.selectField(t('bank.withdraw.howMuch'), {
      customId: FORM_FIELDS.choice,
      placeholder: t('bank.withdraw.howMuch'),
      options: [
        { label: available ? t('bank.withdraw.all', { amount: ui.silver(available) }) : t('bank.withdraw.allPlain'), value: 'all', default: true },
        { label: available ? t('bank.withdraw.half', { amount: ui.silver(Math.floor(available / 2)) }) : t('bank.withdraw.halfPlain'), value: 'half' },
        { label: t('bank.withdraw.other'), value: 'other' },
      ],
    }),
    ui.textField({
      customId: FORM_FIELDS.amount,
      label: t('bank.withdraw.otherLabel'),
      placeholder: t('bank.withdraw.otherHint'),
      required: false,
      maxLength: 20,
    }),
  ]);
}

/** After the request: the real total in the title, the note about whole credits in small print. */
export function withdrawSentView(ui: Kit, input: { total: number; asked: number | null; historyId: string }): UiMessage {
  const { t } = ui;
  const lines = [t('bank.withdraw.sentBody')];
  if (input.asked !== null && Math.round(input.asked) > Math.round(input.total)) {
    lines.push(`-# ${t('bank.withdraw.partial', { asked: ui.silver(input.asked), amount: ui.silver(input.total) })}`);
  }
  return short(ui, 'success', t('bank.withdraw.sentTitle', { amount: ui.silver(input.total) }), lines.join('\n'), [
    ui.row(ui.button({ label: t('bank.panel.history'), customId: input.historyId })),
  ]);
}

export function withdrawInvalidView(ui: Kit): UiMessage {
  return short(ui, 'warning', ui.t('bank.withdraw.invalidTitle'), ui.t('bank.withdraw.invalidBody'));
}

export function withdrawEmptyView(ui: Kit): UiMessage {
  return short(ui, 'info', ui.t('bank.withdraw.emptyTitle'), ui.t('bank.withdraw.emptyBody'));
}

/** No credit fits the amount: offer the amounts that do instead of explaining. */
export function withdrawNoFitView(ui: Kit, input: { asked: number; smallest: number; exactId: string; allId: string }): UiMessage {
  const { t } = ui;
  return short(ui, 'warning', t('bank.withdraw.noFitTitle', { asked: ui.silver(input.asked) }), t('bank.withdraw.noFitBody', { smallest: ui.silver(input.smallest) }), [
    ui.row(
      ui.button({ label: t('bank.withdraw.withdrawExact', { amount: ui.silver(input.smallest) }), customId: input.exactId, tone: 'success' }),
      ui.button({ label: t('bank.withdraw.withdrawAll'), customId: input.allId }),
    ),
  ]);
}

export function withdrawGuildsView(ui: Kit): UiMessage {
  return short(ui, 'warning', ui.t('bank.withdraw.guildsTitle'), ui.t('bank.withdraw.guildsBody'), [ui.row(ui.openOnSite('/bank'))]);
}

// ── Movements ───────────────────────────────────────────────────────────────

export interface HistoryInput {
  otherDiscordId: string | null;
  items: readonly TransactionView[];
  page: number;
  pages: number;
  filter: HistoryFilter;
  pageId: (page: number) => string;
  /** Custom id of the status filter. */
  filterId: string;
  /** Custom id of "Manage a movement…" (edit or delete); `null` hides it. */
  manageId: string | null;
}

/** One movement as a line: date, icon and kind, signed amount, status. */
function movementLine(ui: Kit, tx: TransactionView): string {
  const { t } = ui;
  return t('bank.history.line', {
    date: ui.ts(tx.created_at, 'd'),
    icon: typeIcon(tx),
    label: typeLabel(t, tx),
    amount: signedSilver(ui, Number(tx.amount) || 0),
    statusIcon: statusIcon(tx.status),
    status: statusLabel(t, tx.status),
  });
}

/** The Movements view: one page of the ledger, newest first, with a status filter and the pages. */
export function historyView(ui: Kit, input: HistoryInput): UiMessage {
  const { t } = ui;
  if (input.items.length === 0 && input.page <= 1 && input.filter === 'all') {
    return short(ui, 'info', t('bank.history.emptyTitle'), t('bank.history.emptyBody'));
  }
  const title = input.otherDiscordId
    ? t('bank.history.titleOther', { user: ui.mention.user(input.otherDiscordId) })
    : t('bank.history.titleSelf');
  const lines = input.items.map((tx) => movementLine(ui, tx));
  const blocks: APIComponentInContainer[] = [
    ui.separator(),
    ui.text(lines.length > 0 ? lines.join('\n') : t('bank.history.emptyFiltered')),
    ui.separator(),
    ui.selectRow({
      customId: input.filterId,
      placeholder: t('bank.history.filter'),
      options: HISTORY_FILTERS.map((filter) => ({
        label: filter === 'all' ? t('bank.history.filterAll') : `${STATUS_ICON[filter]} ${t(`bank.statusChoice.${filter}`)}`,
        value: filter,
        default: filter === input.filter || undefined,
      })),
    }),
  ];
  if (input.manageId && input.items.length > 0) {
    blocks.push(
      ui.selectRow({
        customId: input.manageId,
        placeholder: t('bank.history.manage'),
        options: input.items.map((tx) => ({
          label: t('bank.history.manageOption', { id: tx.id, label: typeLabel(t, tx), amount: signedSilver(ui, Number(tx.amount) || 0) }),
          value: String(tx.id),
          description: statusLabel(t, tx.status),
        })),
      }),
    );
  }
  const actions = input.pages > 1 ? [ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId })] : [];
  return ui.card({ tone: 'brand', area: t('bank.area'), title, titleLevel: 2, blocks, actions });
}

// ── Staff: the queue ────────────────────────────────────────────────────────

export interface PendingInput {
  items: readonly TransactionView[];
  total: number;
  page: number;
  pages: number;
  reviewId: (transactionId: number) => string;
  pageId: (page: number) => string;
}

/** The staff queue, paginated in Discord: each request with its "Review" button. */
export function pendingView(ui: Kit, input: PendingInput): UiMessage {
  const { t } = ui;
  if (input.items.length === 0 && input.page <= 1) return pendingEmptyView(ui);
  const sections = input.items.map((tx) =>
    ui.section(
      t('bank.pending.line', {
        user: ui.plain(tx.to_username, 40),
        amount: ui.silver(Number(tx.amount) || 0),
        when: ui.ts(tx.requested_at ?? tx.created_at, 'R'),
      }),
      ui.button({ label: t('bank.pending.review'), customId: input.reviewId(tx.id) }),
    ),
  );
  return ui.card({
    tone: 'warning',
    area: t('bank.area'),
    headerExtra: [t('bank.pending.header')],
    title: t.plural('bank.pending.title', input.total),
    titleLevel: 2,
    blocks: [ui.separator(), ...sections, ui.separator()],
    actions: input.pages > 1 ? [ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId })] : [],
  });
}

export function pendingEmptyView(ui: Kit): UiMessage {
  return short(ui, 'info', ui.t('bank.pending.emptyTitle'), ui.t('bank.pending.emptyBody'));
}

export function pendingGoneView(ui: Kit): UiMessage {
  return short(ui, 'info', ui.t('bank.pending.goneTitle'), ui.t('bank.pending.goneBody'));
}

export interface ReviewInput {
  tx: TransactionView;
  member: string;
  approveId: string;
  rejectId: string;
  /** Custom id of "⏭️ Next" (skip to the next request); `null` hides it. */
  skipId: string | null;
}

/** One request with Approve and Reject: the amount as the second title. */
export function reviewView(ui: Kit, input: ReviewInput): UiMessage {
  const { t } = ui;
  const buttons = [
    ui.button({ label: t('bank.review.approve'), customId: input.approveId, tone: 'success' }),
    ui.button({ label: t('bank.review.reject'), customId: input.rejectId, tone: 'danger' }),
  ];
  if (input.skipId) buttons.push(ui.button({ label: t('bank.review.skip'), customId: input.skipId }));
  buttons.push(ui.linkButton(t('bank.review.profile'), ui.deepLink(`/users/${input.tx.to_user_id}`)));
  return ui.card({
    tone: 'warning',
    area: t('bank.area'),
    headerExtra: [t('bank.review.header', { id: input.tx.id })],
    title: t('bank.review.title', { user: input.member }),
    titleLevel: 2,
    body: [
      `### ${t('bank.review.amount', { amount: ui.silver(Number(input.tx.amount) || 0) })}`,
      t('bank.review.requested', { when: ui.ts(input.tx.requested_at ?? input.tx.created_at, 'R') }),
    ].join('\n'),
    blocks: [ui.separator()],
    actions: [ui.row(...buttons)],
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
    headerExtra: [t(approved ? 'bank.decided.approvedHeader' : 'bank.decided.rejectedHeader', { id: input.transactionId })],
    title: t('bank.review.title', { user: input.member }),
    titleLevel: 2,
    body: [
      `### ${t('bank.review.amount', { amount: ui.silver(input.amount) })}`,
      t(approved ? 'bank.decided.approvedLine' : 'bank.decided.rejectedLine', {
        officer: ui.mention.user(input.officerDiscordId),
        when: ui.ts(input.at, 't'),
      }),
    ].join('\n'),
  });
}

/** The private answer after a decision from the queue, with "⏭️ Next in queue". */
export function decidedReplyView(
  ui: Kit,
  input: { transactionId: number; decision: Decision; member: string; amount: number; dmSent: boolean | null; nextId: string | null },
): UiMessage {
  const { t } = ui;
  const approved = input.decision === 'approved';
  const lines = [t('bank.decided.replyBody', { amount: ui.silver(input.amount), user: input.member })];
  if (input.dmSent !== null) lines.push(`-# ${t(input.dmSent ? 'bank.decided.dmSent' : 'bank.decided.dmFailed')}`);
  return short(
    ui,
    approved ? 'success' : 'denied',
    t(approved ? 'bank.decided.replyApproved' : 'bank.decided.replyRejected', { id: input.transactionId }),
    lines.join('\n'),
    input.nextId ? [ui.row(ui.button({ label: t('bank.decided.next'), customId: input.nextId, tone: 'primary' }))] : [],
  );
}

/**
 * The member's DM with the outcome, in the server's language. Its buttons open the website: a
 * direct message has no server, so a bot button there could not check who clicks.
 */
export function withdrawDmView(ui: Kit, input: { decision: Decision; amount: number; officerDiscordId: string }): UiMessage {
  const { t } = ui;
  const approved = input.decision === 'approved';
  return ui.card({
    tone: approved ? 'success' : 'denied',
    area: t('bank.area'),
    title: t(approved ? 'bank.dm.approvedTitle' : 'bank.dm.rejectedTitle'),
    titleLevel: 2,
    body: [
      `### ${t('bank.dm.amount', { amount: ui.silver(input.amount) })}`,
      t(approved ? 'bank.dm.approvedBody' : 'bank.dm.rejectedBody', { officer: ui.mention.user(input.officerDiscordId) }),
    ].join('\n'),
    actions: [ui.row(ui.openOnSite('/bank', t(approved ? 'bank.dm.balance' : 'bank.dm.again')))],
  });
}

// ── Movements (staff) ───────────────────────────────────────────────────────

export function txAddFormView(ui: Kit, customId: string): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(customId, t('bank.tx.add.formTitle'), [
    ui.textField({ customId: TX_FIELDS.amount, label: t('bank.tx.add.amountLabel'), placeholder: t('bank.tx.add.amountHint'), maxLength: 20 }),
  ]);
}

export function txAddedView(ui: Kit, input: { id: number; amount: number; member: string }): UiMessage {
  return short(
    ui,
    'success',
    ui.t('bank.tx.add.doneTitle', { id: input.id }),
    ui.t('bank.tx.add.doneBody', { amount: signedSilver(ui, input.amount), user: input.member }),
  );
}

/** One movement picked from the Movements, with Edit and Delete as the staff member may use them. */
export function txManageView(ui: Kit, input: { tx: TransactionView; editId: string | null; deleteId: string | null }): UiMessage {
  const { t } = ui;
  const { tx } = input;
  const buttons = [];
  if (input.editId) buttons.push(ui.button({ label: t('bank.tx.manage.edit'), customId: input.editId }));
  if (input.deleteId) buttons.push(ui.button({ label: t('bank.tx.manage.delete'), customId: input.deleteId, tone: 'danger' }));
  return short(
    ui,
    'brand',
    t('bank.tx.manage.title', { id: tx.id }),
    [
      t('bank.tx.manage.line', {
        icon: typeIcon(tx),
        label: typeLabel(t, tx),
        amount: signedSilver(ui, Number(tx.amount) || 0),
        statusIcon: statusIcon(tx.status),
        status: statusLabel(t, tx.status),
      }),
      t('bank.tx.manage.date', { when: ui.ts(tx.created_at, 'f') }),
    ].join('\n'),
    buttons.length > 0 ? [ui.row(...buttons)] : [],
  );
}

export function txGoneView(ui: Kit): UiMessage {
  return short(ui, 'info', ui.t('bank.tx.manage.goneTitle'), ui.t('bank.tx.manage.goneBody'));
}

/** The edit form: a new amount, a new status, or both; an empty field keeps the value. */
export function txEditFormView(ui: Kit, input: { customId: string; id: number }): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(input.customId, t('bank.tx.edit.formTitle', { id: input.id }), [
    ui.textField({
      customId: TX_FIELDS.amount,
      label: t('bank.tx.edit.amountLabel'),
      placeholder: t('bank.tx.edit.amountHint'),
      required: false,
      maxLength: 20,
    }),
    ui.selectField(
      t('bank.tx.edit.statusLabel'),
      {
        customId: TX_FIELDS.status,
        placeholder: t('bank.tx.edit.statusHint'),
        required: false,
        minValues: 0,
        maxValues: 1,
        options: TRANSACTION_STATUSES.map((s) => ({ label: `${STATUS_ICON[s]} ${t(`bank.statusChoice.${s}`)}`, value: s })),
      },
    ),
  ]);
}

export function txUpdatedView(ui: Kit, input: { id: number; amount: number; status: TransactionStatus | string }): UiMessage {
  return short(
    ui,
    'success',
    ui.t('bank.tx.edit.doneTitle', { id: input.id }),
    ui.t('bank.tx.edit.doneBody', {
      amount: signedSilver(ui, input.amount),
      statusIcon: statusIcon(input.status),
      status: statusLabel(ui.t, input.status),
    }),
  );
}

export function txNothingView(ui: Kit): UiMessage {
  return short(ui, 'warning', ui.t('bank.tx.edit.nothingTitle'), ui.t('bank.tx.edit.nothingBody'));
}

export function txDeleteConfirmCopy(t: Translator, id: number): { title: string; body: string; confirmLabel: string } {
  return {
    title: t('bank.tx.delete.confirmTitle', { id }),
    body: t('bank.tx.delete.confirmBody'),
    confirmLabel: t('bank.tx.delete.confirmButton'),
  };
}

export function txDeletedView(ui: Kit, id: number): UiMessage {
  return short(ui, 'success', ui.t('bank.tx.delete.doneTitle', { id }), ui.t('bank.tx.delete.doneBody'));
}

export function txAmountInvalidView(ui: Kit): UiMessage {
  return short(ui, 'warning', ui.t('bank.tx.amountInvalidTitle'), ui.t('bank.tx.amountInvalidBody'));
}

export function notMemberView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('bank.notMember.title', { user: ui.mention.user(discordId) }),
    body: ui.t('bank.notMember.body'),
  });
}
