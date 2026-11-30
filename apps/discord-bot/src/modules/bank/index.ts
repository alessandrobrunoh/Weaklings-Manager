import { resolveInternalUserId } from '../../api/resolve-user.js';
import {
  bool,
  choice,
  defineCommand,
  defineComponent,
  defineModule,
  describe,
  int,
  member,
  perm,
  snowflake,
  type BaseCtx,
  type CommandCtx,
} from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import { creditGroups, parseAmount, pickCredits } from './amount.js';
import {
  HISTORY_PAGE_SIZE,
  TRANSACTION_STATUSES,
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
  type UpdateTransactionRequest,
} from './api.js';
import {
  FORM_FIELDS,
  balanceView,
  decidedCardView,
  decidedReplyView,
  historyView,
  memberLabel,
  notMemberView,
  pendingGoneView,
  pendingView,
  reviewView,
  txAddedView,
  txAmountInvalidView,
  txDeleteConfirmCopy,
  txDeletedView,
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
} from './view.js';

/** Who reviews withdrawal requests. */
const ACCEPT = perm('bank.withdraw.accept');
/** Reading another member's balance or movements (enforced by the backend as well). */
const VIEW_OTHERS = perm('bank.view_others');

// ── Withdrawal ──────────────────────────────────────────────────────────────

/** "Withdraw" on the balance card (and the legacy "Request payout" button): opens the form. */
export const bankWithdraw = defineComponent({
  id: 'bank:withdraw',
  module: 'bank',
  kind: 'button',
  params: { all: bool() },
  access: member(),
  ackMode: 'modal',
  legacy: (customId) => (customId === 'bank:request_all' ? { all: true } : undefined),
  run: async (ctx, { all }) => {
    await ctx.showModal(
      withdrawFormView(ctx.ui, {
        customId: bankWithdrawForm.encode({}),
        value: all ? ctx.t('bank.withdraw.allWord') : undefined,
      }),
    );
  },
});

/** The withdrawal form. */
export const bankWithdrawForm = defineComponent({
  id: 'bank:withdraw-form',
  module: 'bank',
  kind: 'modal',
  params: {},
  access: member(),
  ackMode: 'reply',
  run: async (ctx) => submitWithdrawal(ctx, ctx.fields?.getTextInputValue(FORM_FIELDS.amount) ?? ''),
});

/**
 * Requests a withdrawal. The backend withdraws whole credits, not sums: for an amount the oldest
 * credits that fit are requested and the member is told the real total.
 */
async function submitWithdrawal(ctx: BaseCtx, raw: string): Promise<UiMessage> {
  const parsed = parseAmount(raw, { allowAll: true });
  if (!parsed) return withdrawInvalidView(ctx.ui);

  const summary = await balance(ctx.api);
  const available = Number(summary.pending_total) || 0;
  if (available <= 0) return withdrawEmptyView(ctx.ui);
  const guildsWithCredit = (summary.guilds ?? []).filter((g) => Number(g.pending_total) > 0);
  if (guildsWithCredit.length > 1) return withdrawGuildsView(ctx.ui);

  if (parsed.kind === 'all' || parsed.value >= available) {
    const requested = await requestWithdrawal(ctx.api, { all: true });
    return withdrawSentView(ctx.ui, { total: sum(requested), asked: null });
  }

  const groups = creditGroups(await requestableCredits(ctx.api));
  const picked = pickCredits(groups, parsed.value);
  if (picked.ids.length === 0) {
    const smallest = Math.min(...groups.map((g) => g.amount));
    return Number.isFinite(smallest) ? withdrawNoFitView(ctx.ui, parsed.value, smallest) : withdrawEmptyView(ctx.ui);
  }
  const requested = await requestWithdrawal(ctx.api, { transaction_ids: picked.ids });
  return withdrawSentView(ctx.ui, { total: sum(requested), asked: parsed.value });
}

function sum(rows: readonly { amount: string | number }[]): number {
  return Math.round(rows.reduce((total, row) => total + (Number(row.amount) || 0), 0) * 100) / 100;
}

// ── Balance and history ─────────────────────────────────────────────────────

/** Page buttons of the movements, and "Movements" on the balance card. `user` 0 is the member. */
export const bankHistory = defineComponent({
  id: 'bank:history',
  module: 'bank',
  kind: 'button',
  params: { user: int(), discord: snowflake(), page: int() },
  access: member(),
  ackMode: 'update',
  run: async (ctx, { user, discord, page }) => {
    if (user !== 0) await ctx.require(VIEW_OTHERS);
    return historyMessage(ctx, user === 0 ? null : { userId: user, discordId: discord }, page);
  },
});

interface Other {
  userId: number;
  discordId: string;
}

async function historyMessage(ctx: BaseCtx, other: Other | null, page: number): Promise<UiMessage> {
  const current = Math.max(1, page);
  const list = await transactions(ctx.api, {
    page: current,
    limit: HISTORY_PAGE_SIZE,
    user_id: other?.userId,
    sort: 'created_at',
    order: 'desc',
  });
  return historyView(ctx.ui, {
    otherDiscordId: other?.discordId ?? null,
    items: list.items,
    page: current,
    pages: list.total_pages,
    pageId: (p) => bankHistory.encode({ user: other?.userId ?? 0, discord: other?.discordId ?? ctx.user.id, page: p }),
  });
}

async function balanceMessage(ctx: BaseCtx, other: Other | null): Promise<UiMessage> {
  const [summary, latest] = await Promise.all([
    balance(ctx.api, other?.userId),
    transactions(ctx.api, { page: 1, limit: 1, user_id: other?.userId, sort: 'created_at', order: 'desc' }).catch(() => null),
  ]);
  return balanceView(ctx.ui, {
    balance: summary,
    lastMovementAt: latest?.items[0]?.created_at ?? null,
    otherDiscordId: other?.discordId ?? null,
    withdrawId: other ? null : bankWithdraw.encode({ all: false }),
    historyId: bankHistory.encode({ user: other?.userId ?? 0, discord: other?.discordId ?? ctx.user.id, page: 1 }),
  });
}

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

// ── Staff: review ───────────────────────────────────────────────────────────

/** "Review" beside a request in `/bank pending`: a private card with Approve and Reject. */
export const bankReview = defineComponent({
  id: 'bank:review',
  module: 'bank',
  kind: 'button',
  params: { txId: int() },
  access: ACCEPT,
  ackMode: 'reply',
  run: async (ctx, { txId }) => {
    const queue = await requestedWithdrawals(ctx.api);
    const tx = queue.items.find((row) => row.id === txId);
    if (!tx) return pendingGoneView(ctx.ui);
    const discordId = await memberDiscordId(ctx.api, tx.to_user_id);
    return reviewView(ctx.ui, {
      tx,
      member: memberLabel(ctx.ui, discordId, tx.to_username),
      approveId: bankApprove.encode({ txId }),
      rejectId: bankReject.encode({ txId }),
    });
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

async function decideByCommand(ctx: CommandCtx, decision: Decision): Promise<UiMessage> {
  const id = ctx.options!.getInteger('id', true);
  const decided = await decide(ctx, id, decision);
  if (!decided) return pendingGoneView(ctx.ui);
  return decidedReplyView(ctx.ui, {
    transactionId: id,
    decision,
    member: memberLabel(ctx.ui, decided.discordId, decided.username),
    amount: decided.amount,
    dmSent: decided.dmSent,
  });
}

// ── Commands ────────────────────────────────────────────────────────────────

const STATUS_CHOICES = TRANSACTION_STATUSES.map((s) => choice(s, `bank.statusChoice.${s}`));

export const bankCommand = defineCommand({
  name: 'bank',
  module: 'bank',
  description: 'bank.command.description',
  groups: { tx: 'bank.tx.description' },
  subcommands: {
    balance: {
      description: 'bank.balance.description',
      access: member(),
      options: (b) => b.addUserOption((o) => describe(o.setName('user'), 'bank.balance.options.user')),
      run: async (ctx) => {
        const other = await otherMember(ctx);
        return isMessage(other) ? other : balanceMessage(ctx, other);
      },
    },
    withdraw: {
      description: 'bank.withdraw.description',
      access: member(),
      ack: 'modal',
      options: (b) =>
        b.addStringOption((o) => describe(o.setName('amount').setMaxLength(20), 'bank.withdraw.options.amount')),
      run: async (ctx) => {
        await ctx.showModal(
          withdrawFormView(ctx.ui, {
            customId: bankWithdrawForm.encode({}),
            value: ctx.options?.getString('amount')?.trim() || undefined,
          }),
        );
      },
    },
    history: {
      description: 'bank.history.description',
      access: member(),
      options: (b) => b.addUserOption((o) => describe(o.setName('user'), 'bank.history.options.user')),
      run: async (ctx) => {
        const other = await otherMember(ctx);
        return isMessage(other) ? other : historyMessage(ctx, other, 1);
      },
    },
    pending: {
      description: 'bank.pending.description',
      access: ACCEPT,
      run: async (ctx) => {
        const queue = await requestedWithdrawals(ctx.api, 25);
        return pendingView(ctx.ui, {
          items: queue.items,
          total: queue.total_items ?? queue.items.length,
          reviewId: (txId) => bankReview.encode({ txId }),
        });
      },
    },
    approve: {
      description: 'bank.approve.description',
      access: ACCEPT,
      options: (b) =>
        b.addIntegerOption((o) => describe(o.setName('id').setRequired(true).setMinValue(1), 'bank.approve.options.id')),
      run: async (ctx) => decideByCommand(ctx, 'approved'),
    },
    reject: {
      description: 'bank.reject.description',
      access: ACCEPT,
      options: (b) =>
        b.addIntegerOption((o) => describe(o.setName('id').setRequired(true).setMinValue(1), 'bank.reject.options.id')),
      run: async (ctx) => decideByCommand(ctx, 'rejected'),
    },
    'tx add': {
      description: 'bank.tx.add.description',
      access: perm('bank.transactions.create'),
      options: (b) =>
        b
          .addUserOption((o) => describe(o.setName('user').setRequired(true), 'bank.tx.add.options.user'))
          .addStringOption((o) =>
            describe(o.setName('amount').setRequired(true).setMaxLength(20), 'bank.tx.add.options.amount'),
          ),
      run: async (ctx) => {
        const options = ctx.options!;
        const parsed = parseAmount(options.getString('amount', true), { signed: true });
        if (parsed?.kind !== 'amount') return txAmountInvalidView(ctx.ui);
        const target = options.getUser('user', true);
        const userId = await resolveInternalUserId(ctx.api, target, options.getMember('user') != null);
        if (userId === null) return notMemberView(ctx.ui, target.id);
        const created = await createTransaction(ctx.api, { to_user_id: userId, amount: String(parsed.value) });
        return txAddedView(ctx.ui, {
          id: created.id,
          amount: Number(created.amount) || parsed.value,
          member: ctx.ui.mention.user(target.id),
        });
      },
    },
    'tx edit': {
      description: 'bank.tx.edit.description',
      access: perm('bank.transactions.edit'),
      options: (b) =>
        b
          .addIntegerOption((o) => describe(o.setName('id').setRequired(true).setMinValue(1), 'bank.tx.edit.options.id'))
          .addStringOption((o) => describe(o.setName('amount').setMaxLength(20), 'bank.tx.edit.options.amount'))
          .addStringOption((o) =>
            describe(o.setName('status').addChoices(...STATUS_CHOICES), 'bank.tx.edit.options.status'),
          ),
      run: async (ctx) => {
        const options = ctx.options!;
        const id = options.getInteger('id', true);
        const rawAmount = options.getString('amount');
        const status = options.getString('status');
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
    },
    'tx delete': {
      description: 'bank.tx.delete.description',
      access: perm('bank.transactions.delete'),
      options: (b) =>
        b.addIntegerOption((o) => describe(o.setName('id').setRequired(true).setMinValue(1), 'bank.tx.delete.options.id')),
      confirm: { render: (ctx) => txDeleteConfirmCopy(ctx.t, ctx.options!.getInteger('id', true)) },
      run: async (ctx) => {
        const id = ctx.options!.getInteger('id', true);
        await deleteTransaction(ctx.api, id);
        return txDeletedView(ctx.ui, id);
      },
    },
  },
});

export const bankModule = defineModule({
  key: 'bank',
  commands: [bankCommand],
  components: [bankWithdraw, bankWithdrawForm, bankHistory, bankReview, bankApprove, bankReject],
});
