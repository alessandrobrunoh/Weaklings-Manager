import { resolveInternalUserId } from '../../api/resolve-user.js';
import {
  bool,
  defineCommand,
  defineComponent,
  defineModule,
  describe,
  int,
  member,
  oneOf,
  perm,
  snowflake,
  type BaseCtx,
  type CommandCtx,
  type ComponentCtx,
} from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import { creditGroups, parseAmount, pickCredits } from './amount.js';
import {
  HISTORY_PAGE_SIZE,
  QUEUE_PAGE_SIZE,
  acceptWithdrawal,
  balance,
  createTransaction,
  deleteTransaction,
  isTransactionStatus,
  memberDiscordId,
  rejectWithdrawal,
  requestWithdrawal,
  requestableCredits,
  requestedWithdrawals,
  transactions,
  updateTransaction,
  type Page,
  type TransactionView,
  type UpdateTransactionRequest,
} from './api.js';
import {
  FORM_FIELDS,
  HISTORY_FILTERS,
  TX_FIELDS,
  balanceView,
  decidedCardView,
  decidedReplyView,
  historyView,
  memberLabel,
  notMemberView,
  pendingEmptyView,
  pendingGoneView,
  pendingView,
  reviewView,
  txAddFormView,
  txAddedView,
  txAmountInvalidView,
  txDeleteConfirmCopy,
  txDeletedView,
  txEditFormView,
  txGoneView,
  txManageView,
  txNothingView,
  txUpdatedView,
  withdrawDmView,
  withdrawEmptyView,
  withdrawFormView,
  withdrawGuildsView,
  withdrawInvalidView,
  withdrawNoFitView,
  withdrawSentView,
  type Decision,
  type HistoryFilter,
} from './view.js';

/** Who reviews withdrawal requests. */
const ACCEPT = perm('bank.withdraw.accept');
/** Reading another member's balance or movements (enforced by the backend as well). */
const VIEW_OTHERS = perm('bank.view_others');
/** The ledger, for the staff: the same rules the old `/bank tx add|edit|delete` had. */
const TX_CREATE = perm('bank.transactions.create');
const TX_EDIT = perm('bank.transactions.edit');
const TX_DELETE = perm('bank.transactions.delete');
const TX_MANAGE = perm('bank.transactions.edit', 'bank.transactions.delete');

/** Another member's bank, opened with `/bank user:`. */
interface Other {
  userId: number;
  discordId: string;
}

/** The ids every Movements component carries: `user` 0 is the member who clicks. */
const WHO = { user: int(), discord: snowflake() };
const FILTER = oneOf(HISTORY_FILTERS);

function whoOf(ctx: BaseCtx, other: Other | null): { user: number; discord: string } {
  return { user: other?.userId ?? 0, discord: other?.discordId ?? ctx.user.id };
}

function otherOf(user: number, discord: string): Other | null {
  return user === 0 ? null : { userId: user, discordId: discord };
}

// ── The panel ───────────────────────────────────────────────────────────────

/**
 * The `/bank` panel of the member (or of `other`): the balance with Withdraw and Movements and,
 * for the staff, the queue and a new movement. `/me` → Bank shows the same message.
 */
export async function bankPanelMessage(ctx: BaseCtx, other: Other | null = null): Promise<UiMessage> {
  const [summary, latest, reviewer, creator] = await Promise.all([
    balance(ctx.api, other?.userId),
    transactions(ctx.api, { page: 1, limit: 1, user_id: other?.userId, sort: 'created_at', order: 'desc' }).catch(() => null),
    ctx.can(ACCEPT),
    ctx.can(TX_CREATE),
  ]);
  const queue = reviewer ? await requestedWithdrawals(ctx.api, 1).catch(() => null) : null;
  const who = whoOf(ctx, other);
  return balanceView(ctx.ui, {
    balance: summary,
    lastMovementAt: latest?.items[0]?.created_at ?? null,
    otherDiscordId: other?.discordId ?? null,
    withdrawId: other ? null : bankWithdraw.encode({ all: false }),
    historyId: bankMoves.encode({ ...who, filter: 'all', page: 1 }),
    queue: queue ? { count: queue.total_items ?? queue.items.length, id: bankPending.encode({ page: 1 }) } : null,
    addId: creator ? bankTxAdd.encode({ user: other?.userId ?? ctx.caps.userId, discord: who.discord }) : null,
  });
}

/** "💰 Bank" on the `/me` panel: the member's own `/bank` panel, as a new private message. */
export const bankOpen = defineComponent({
  id: 'bank:open',
  module: 'bank',
  kind: 'button',
  params: {},
  access: member(),
  ackMode: 'reply',
  run: async (ctx): Promise<UiMessage> => bankPanelMessage(ctx),
});

/**
 * The member a `user:` option names, when it is someone else: needs `bank.view_others` before
 * anything is read. `null` for the member themself; a notice when the user is not in the server.
 */
async function otherMember(ctx: CommandCtx): Promise<Other | null | UiMessage> {
  const target = ctx.options?.getUser('user') ?? null;
  if (!target || target.id === ctx.user.id) return null;
  await ctx.require(VIEW_OTHERS);
  const userId = await resolveInternalUserId(ctx.api, target, ctx.options?.getMember('user') != null);
  return userId === null ? notMemberView(ctx.ui, target.id) : { userId, discordId: target.id };
}

function isMessage(value: unknown): value is UiMessage {
  return Boolean(value && typeof value === 'object' && 'components' in value);
}

// ── Withdrawal ──────────────────────────────────────────────────────────────

/** "Withdraw" on the panel (and the legacy "Request payout" button): opens the form. */
export const bankWithdraw = defineComponent({
  id: 'bank:withdraw',
  module: 'bank',
  kind: 'button',
  params: { all: bool() },
  access: member(),
  ackMode: 'modal',
  legacy: (customId) => (customId === 'bank:request_all' ? { all: true } : undefined),
  run: async (ctx) => {
    // The figures only label the choices: without them the form still works.
    const summary = await balance(ctx.api).catch(() => null);
    await ctx.showModal(
      withdrawFormView(ctx.ui, {
        customId: bankWithdrawForm.encode({}),
        available: summary ? Number(summary.pending_total) || 0 : null,
      }),
    );
  },
});

type Want = { kind: 'all' } | { kind: 'half' } | { kind: 'amount'; value: number };

function textField(ctx: ComponentCtx, id: string): string {
  try {
    return ctx.fields?.getTextInputValue(id)?.trim() ?? '';
  } catch {
    return '';
  }
}

/** The withdrawal form: a typed amount wins over the quick choice. */
export const bankWithdrawForm = defineComponent({
  id: 'bank:withdraw-form',
  module: 'bank',
  kind: 'modal',
  params: {},
  access: member(),
  ackMode: 'reply',
  run: async (ctx) => {
    const typed = textField(ctx, FORM_FIELDS.amount);
    const [choice] = ctx.fields?.getStringSelectValues(FORM_FIELDS.choice) ?? [];
    if (typed) {
      const parsed = parseAmount(typed, { allowAll: true });
      if (!parsed) return withdrawInvalidView(ctx.ui);
      return submitWithdrawal(ctx, parsed);
    }
    if (choice === 'other') return withdrawInvalidView(ctx.ui);
    return submitWithdrawal(ctx, choice === 'half' ? { kind: 'half' } : { kind: 'all' });
  },
});

/** "Withdraw 620,000" and "Withdraw all" when no credit fits: `amount` 0 is everything. */
export const bankWithdrawQuick = defineComponent({
  id: 'bank:withdraw-quick',
  module: 'bank',
  kind: 'button',
  params: { amount: int() },
  access: member(),
  ackMode: 'reply',
  run: async (ctx, { amount }) => submitWithdrawal(ctx, amount > 0 ? { kind: 'amount', value: amount } : { kind: 'all' }),
});

/**
 * Requests a withdrawal. The backend withdraws whole credits, not sums: for an amount the oldest
 * credits that fit are requested and the member is told the real total.
 */
async function submitWithdrawal(ctx: BaseCtx, want: Want): Promise<UiMessage> {
  const summary = await balance(ctx.api);
  const available = Number(summary.pending_total) || 0;
  if (available <= 0) return withdrawEmptyView(ctx.ui);
  const guildsWithCredit = (summary.guilds ?? []).filter((g) => Number(g.pending_total) > 0);
  if (guildsWithCredit.length > 1) return withdrawGuildsView(ctx.ui);

  const historyId = bankMoves.encode({ ...whoOf(ctx, null), filter: 'all', page: 1 });
  const asked = want.kind === 'all' ? available : want.kind === 'half' ? Math.floor(available / 2) : want.value;
  if (want.kind === 'all' || asked >= available) {
    const requested = await requestWithdrawal(ctx.api, { all: true });
    return withdrawSentView(ctx.ui, { total: sum(requested), asked: null, historyId });
  }

  const groups = creditGroups(await requestableCredits(ctx.api));
  const picked = pickCredits(groups, asked);
  if (picked.ids.length === 0) {
    const smallest = Math.min(...groups.map((g) => g.amount));
    if (!Number.isFinite(smallest)) return withdrawEmptyView(ctx.ui);
    return withdrawNoFitView(ctx.ui, {
      asked,
      smallest,
      exactId: bankWithdrawQuick.encode({ amount: Math.ceil(smallest) }),
      allId: bankWithdrawQuick.encode({ amount: 0 }),
    });
  }
  const requested = await requestWithdrawal(ctx.api, { transaction_ids: picked.ids });
  return withdrawSentView(ctx.ui, { total: sum(requested), asked, historyId });
}

function sum(rows: readonly { amount: string | number }[]): number {
  return Math.round(rows.reduce((total, row) => total + (Number(row.amount) || 0), 0) * 100) / 100;
}

// ── Movements ───────────────────────────────────────────────────────────────

async function historyMessage(ctx: BaseCtx, other: Other | null, filter: HistoryFilter, page: number): Promise<UiMessage> {
  const current = Math.max(1, page);
  const [list, manager] = await Promise.all([
    transactions(ctx.api, {
      page: current,
      limit: HISTORY_PAGE_SIZE,
      user_id: other?.userId,
      status: filter === 'all' ? undefined : filter,
      sort: 'created_at',
      order: 'desc',
    }),
    ctx.can(TX_MANAGE),
  ]);
  const who = whoOf(ctx, other);
  return historyView(ctx.ui, {
    otherDiscordId: other?.discordId ?? null,
    items: list.items,
    page: current,
    pages: list.total_pages,
    filter,
    pageId: (p) => bankMoves.encode({ ...who, filter, page: p }),
    filterId: bankMovesFilter.encode(who),
    manageId: manager ? bankTxPick.encode({ ...who, filter, page: current }) : null,
  });
}

async function readOthers(ctx: BaseCtx, user: number): Promise<void> {
  if (user !== 0) await ctx.require(VIEW_OTHERS);
}

/** "Movements" on the panel and the page buttons; `user` 0 is the member who clicks. */
export const bankMoves = defineComponent({
  id: 'bank:moves',
  module: 'bank',
  kind: 'button',
  params: { ...WHO, filter: FILTER, page: int() },
  access: member(),
  ackMode: 'update',
  run: async (ctx, { user, discord, filter, page }) => {
    await readOthers(ctx, user);
    return historyMessage(ctx, otherOf(user, discord), filter, page);
  },
});

/** The status filter of the Movements. */
export const bankMovesFilter = defineComponent({
  id: 'bank:moves-filter',
  module: 'bank',
  kind: 'select',
  params: WHO,
  access: member(),
  ackMode: 'update',
  run: async (ctx, { user, discord }) => {
    await readOthers(ctx, user);
    const picked = ctx.values[0];
    const filter: HistoryFilter = isTransactionStatus(picked) ? picked : 'all';
    return historyMessage(ctx, otherOf(user, discord), filter, 1);
  },
});

/** Page buttons of Movements posted before the filter (`v1:bank:history:{user}:{discord}:{page}`). */
export const bankHistory = defineComponent({
  id: 'bank:history',
  module: 'bank',
  kind: 'button',
  params: { ...WHO, page: int() },
  access: member(),
  ackMode: 'update',
  run: async (ctx, { user, discord, page }) => {
    await readOthers(ctx, user);
    return historyMessage(ctx, otherOf(user, discord), 'all', page);
  },
});

// ── Movements: the staff ledger ─────────────────────────────────────────────

/** "➕ Movement" on a panel: the amount form for the member the panel shows. */
export const bankTxAdd = defineComponent({
  id: 'bank:tx-add',
  module: 'bank',
  kind: 'button',
  params: WHO,
  access: TX_CREATE,
  ackMode: 'modal',
  run: async (ctx, ids) => {
    await ctx.showModal(txAddFormView(ctx.ui, bankTxAddForm.encode(ids)));
  },
});

export const bankTxAddForm = defineComponent({
  id: 'bank:tx-add-form',
  module: 'bank',
  kind: 'modal',
  params: WHO,
  access: TX_CREATE,
  ackMode: 'reply',
  run: async (ctx, { user, discord }) => {
    const parsed = parseAmount(textField(ctx, TX_FIELDS.amount), { signed: true });
    if (parsed?.kind !== 'amount') return txAmountInvalidView(ctx.ui);
    const created = await createTransaction(ctx.api, { to_user_id: user, amount: String(parsed.value) });
    return txAddedView(ctx.ui, { id: created.id, amount: Number(created.amount) || parsed.value, member: ctx.ui.mention.user(discord) });
  },
});

/** "Manage a movement…" under the Movements: the movement with Edit and Delete. */
export const bankTxPick = defineComponent({
  id: 'bank:tx-pick',
  module: 'bank',
  kind: 'select',
  params: { ...WHO, filter: FILTER, page: int() },
  access: TX_MANAGE,
  ackMode: 'reply',
  run: async (ctx, { user, discord, filter, page }) => {
    await readOthers(ctx, user);
    const id = Number(ctx.values[0]);
    const other = otherOf(user, discord);
    const list = await transactions(ctx.api, {
      page: Math.max(1, page),
      limit: HISTORY_PAGE_SIZE,
      user_id: other?.userId,
      status: filter === 'all' ? undefined : filter,
      sort: 'created_at',
      order: 'desc',
    });
    const tx = list.items.find((row) => row.id === id);
    if (!tx) return txGoneView(ctx.ui);
    const [canEdit, canDelete] = await Promise.all([ctx.can(TX_EDIT), ctx.can(TX_DELETE)]);
    return txManageView(ctx.ui, {
      tx,
      editId: canEdit ? bankTxEdit.encode({ id }) : null,
      deleteId: canDelete ? bankTxDelete.encode({ id }) : null,
    });
  },
});

export const bankTxEdit = defineComponent({
  id: 'bank:tx-edit',
  module: 'bank',
  kind: 'button',
  params: { id: int() },
  access: TX_EDIT,
  ackMode: 'modal',
  run: async (ctx, { id }) => {
    await ctx.showModal(txEditFormView(ctx.ui, { customId: bankTxEditForm.encode({ id }), id }));
  },
});

export const bankTxEditForm = defineComponent({
  id: 'bank:tx-edit-form',
  module: 'bank',
  kind: 'modal',
  params: { id: int() },
  access: TX_EDIT,
  ackMode: 'reply',
  run: async (ctx, { id }) => {
    const rawAmount = textField(ctx, TX_FIELDS.amount);
    const [status] = ctx.fields?.getStringSelectValues(TX_FIELDS.status) ?? [];
    const body: UpdateTransactionRequest = {};
    if (rawAmount) {
      const parsed = parseAmount(rawAmount, { signed: true });
      if (parsed?.kind !== 'amount') return txAmountInvalidView(ctx.ui);
      body.amount = String(parsed.value);
    }
    if (isTransactionStatus(status)) body.status = status;
    if (Object.keys(body).length === 0) return txNothingView(ctx.ui);
    const updated = await updateTransaction(ctx.api, id, body);
    return txUpdatedView(ctx.ui, { id: updated.id, amount: Number(updated.amount) || 0, status: updated.status });
  },
});

export const bankTxDelete = defineComponent({
  id: 'bank:tx-delete',
  module: 'bank',
  kind: 'button',
  params: { id: int() },
  access: TX_DELETE,
  ackMode: 'update',
  confirm: { render: (ctx, { id }) => txDeleteConfirmCopy(ctx.t, id) },
  run: async (ctx, { id }) => {
    await deleteTransaction(ctx.api, id);
    return txDeletedView(ctx.ui, id);
  },
});

// ── Staff: the queue ────────────────────────────────────────────────────────

/** "⏳ To approve" on the panel and the queue's page buttons. */
export const bankPending = defineComponent({
  id: 'bank:pending',
  module: 'bank',
  kind: 'button',
  params: { page: int() },
  access: ACCEPT,
  ackMode: 'update',
  run: async (ctx, { page }): Promise<UiMessage> => {
    const current = Math.max(1, page);
    const queue = await requestedWithdrawals(ctx.api, QUEUE_PAGE_SIZE, current);
    return pendingView(ctx.ui, {
      items: queue.items,
      total: queue.total_items ?? queue.items.length,
      page: current,
      pages: queue.total_pages,
      reviewId: (txId) => bankReview.encode({ txId }),
      pageId: (p) => bankPending.encode({ page: p }),
    });
  },
});

/** One request of the queue as a private review; `txId` null means the queue is empty. */
async function reviewMessage(ctx: BaseCtx, txId: number | null, read?: Page<TransactionView>): Promise<UiMessage> {
  if (txId === null) return pendingEmptyView(ctx.ui);
  const queue = read ?? (await requestedWithdrawals(ctx.api));
  const tx = queue.items.find((row) => row.id === txId);
  if (!tx) return pendingGoneView(ctx.ui);
  const discordId = await memberDiscordId(ctx.api, tx.to_user_id);
  return reviewView(ctx.ui, {
    tx,
    member: memberLabel(ctx.ui, discordId, tx.to_username),
    approveId: bankDecide.encode({ txId: tx.id, approve: true }),
    rejectId: bankDecide.encode({ txId: tx.id, approve: false }),
    skipId: queue.items.length > 1 ? bankNext.encode({ after: tx.id }) : null,
  });
}

/** "Review" beside a request in the queue: a private card with Approve, Reject and Next. */
export const bankReview = defineComponent({
  id: 'bank:review',
  module: 'bank',
  kind: 'button',
  params: { txId: int() },
  access: ACCEPT,
  ackMode: 'reply',
  run: async (ctx, { txId }) => reviewMessage(ctx, txId),
});

/**
 * "⏭️ Next" on a private review (skip) and after a decision: the request after `after` in the
 * queue, or the first one when `after` is 0 or no longer waiting.
 */
export const bankNext = defineComponent({
  id: 'bank:next',
  module: 'bank',
  kind: 'button',
  params: { after: int() },
  access: ACCEPT,
  ackMode: 'update',
  run: async (ctx, { after }) => {
    const queue = await requestedWithdrawals(ctx.api);
    const index = queue.items.findIndex((row) => row.id === after);
    const next = (index >= 0 ? queue.items[index + 1] : undefined) ?? queue.items.find((row) => row.id !== after);
    return reviewMessage(ctx, next?.id ?? null, queue);
  },
});

interface Decided {
  transactionId: number;
  decision: Decision;
  amount: number;
  discordId: string | null;
  username: string;
  dmSent: boolean | null;
}

/**
 * Approves or rejects one request as the member who clicked, then tells the requester by DM.
 * The DM is best effort: closed DMs never undo or hide the decision. `null` when the request
 * was no longer waiting (nothing changed).
 */
async function decide(ctx: BaseCtx, transactionId: number, decision: Decision): Promise<Decided | null> {
  const rows = decision === 'approved' ? await acceptWithdrawal(ctx.api, transactionId) : await rejectWithdrawal(ctx.api, transactionId);
  const tx = rows.find((row) => row.id === transactionId) ?? rows[0];
  if (!tx) return null;
  const amount = sum(rows);
  const discordId = await memberDiscordId(ctx.api, tx.to_user_id);
  const dmSent = discordId
    ? await ctx.dm(discordId, withdrawDmView(ctx.uiPublic, { decision, amount, officerDiscordId: ctx.user.id }))
    : null;
  return { transactionId, decision, amount, discordId, username: tx.to_username, dmSent };
}

/** Approve/Reject on a private review: the outcome replaces it, with "⏭️ Next in queue". */
export const bankDecide = defineComponent({
  id: 'bank:decide',
  module: 'bank',
  kind: 'button',
  params: { txId: int(), approve: bool() },
  access: ACCEPT,
  ackMode: 'update',
  run: async (ctx, { txId, approve }) => {
    const decision: Decision = approve ? 'approved' : 'rejected';
    const decided = await decide(ctx, txId, decision);
    if (!decided) return pendingGoneView(ctx.ui);
    return decidedReplyView(ctx.ui, {
      transactionId: txId,
      decision,
      member: memberLabel(ctx.ui, decided.discordId, decided.username),
      amount: decided.amount,
      dmSent: decided.dmSent,
      nextId: bankNext.encode({ after: 0 }),
    });
  },
});

/**
 * Approve/Reject on the staff card. The card is updated in place for everyone with the outcome,
 * who decided and when; it is a channel message, so it is drawn in the server's language.
 * `embeds: []` converts a card the backend posted as an embed.
 */
async function decideOnCard(ctx: BaseCtx, transactionId: number, decision: Decision): Promise<UiMessage | void> {
  const decided = await decide(ctx, transactionId, decision);
  if (!decided) {
    await ctx.followUp(pendingGoneView(ctx.ui));
    return;
  }
  const card = decidedCardView(ctx.uiPublic, {
    transactionId,
    decision,
    member: memberLabel(ctx.uiPublic, decided.discordId, decided.username),
    amount: decided.amount,
    officerDiscordId: ctx.user.id,
    at: Date.now(),
  });
  return Object.assign(card, { embeds: [] });
}

function legacyId(prefix: string): (customId: string) => { txId: number } | undefined {
  const pattern = new RegExp(`^${prefix}:(\\d{1,16})$`);
  return (customId) => {
    const match = pattern.exec(customId);
    return match ? { txId: Number(match[1]) } : undefined;
  };
}

/** "Approve" on a withdrawal request card (`v1:bank:approve:{txId}`; legacy `bank:accept:{txId}`). */
export const bankApprove = defineComponent({
  id: 'bank:approve',
  module: 'bank',
  kind: 'button',
  params: { txId: int() },
  access: ACCEPT,
  ackMode: 'update',
  legacy: legacyId('bank:accept'),
  run: async (ctx, { txId }) => decideOnCard(ctx, txId, 'approved'),
});

/** "Reject" on a withdrawal request card (`v1:bank:reject:{txId}`; legacy `bank:reject:{txId}`). */
export const bankReject = defineComponent({
  id: 'bank:reject',
  module: 'bank',
  kind: 'button',
  params: { txId: int() },
  access: ACCEPT,
  ackMode: 'update',
  legacy: legacyId('bank:reject'),
  run: async (ctx, { txId }) => decideOnCard(ctx, txId, 'rejected'),
});

// ── Command ─────────────────────────────────────────────────────────────────

/** `/bank [user]`: the panel; everything else happens from its buttons. */
export const bankCommand = defineCommand({
  name: 'bank',
  module: 'bank',
  description: 'bank.command.description',
  access: member(),
  options: (b) => b.addUserOption((o) => describe(o.setName('user'), 'bank.command.options.user')),
  run: async (ctx) => {
    const other = await otherMember(ctx);
    return isMessage(other) ? other : bankPanelMessage(ctx, other);
  },
});

export const bankModule = defineModule({
  key: 'bank',
  commands: [bankCommand],
  components: [
    bankOpen,
    bankWithdraw,
    bankWithdrawForm,
    bankWithdrawQuick,
    bankMoves,
    bankMovesFilter,
    bankHistory,
    bankTxAdd,
    bankTxAddForm,
    bankTxPick,
    bankTxEdit,
    bankTxEditForm,
    bankTxDelete,
    bankPending,
    bankReview,
    bankNext,
    bankDecide,
    bankApprove,
    bankReject,
  ],
});
