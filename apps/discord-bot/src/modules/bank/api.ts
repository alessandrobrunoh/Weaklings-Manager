import type { components } from '../../api/gen.js';
import type { ActorApi } from '../../framework/index.js';

type Schemas = components['schemas'];

export type BalanceSummary = Schemas['BalanceSummary'];
export type TransactionView = Schemas['TransactionView'];
export type TransactionStatus = Schemas['TransactionStatus'];
export type WithdrawRequest = Schemas['WithdrawRequest'];
export type CreateTransactionRequest = Schemas['CreateTransactionRequest'];
export type UpdateTransactionRequest = Schemas['UpdateTransactionRequest'];

export const TRANSACTION_STATUSES: readonly TransactionStatus[] = ['pending', 'requested', 'rejected', 'withdrawn', 'donated', 'expired'];

export function isTransactionStatus(value: unknown): value is TransactionStatus {
  return typeof value === 'string' && (TRANSACTION_STATUSES as readonly string[]).includes(value);
}

export interface Page<T> {
  items: T[];
  total_items: number;
  total_pages: number;
  current_page: number;
  limit: number;
}

/** Movements per page of the Movements view. */
export const HISTORY_PAGE_SIZE = 10;

/** Requests per page of the staff queue. */
export const QUEUE_PAGE_SIZE = 5;

/** The member's balance, or another member's (`bank.view_others`, checked by the backend). */
export function balance(api: ActorApi, userId?: number): Promise<BalanceSummary> {
  return api.get<BalanceSummary>('api/bank/balance', userId ? { user_id: userId } : undefined);
}

export interface TransactionQuery {
  page?: number;
  limit?: number;
  user_id?: number;
  status?: TransactionStatus;
  /** Every member's rows (the review queue): `bank.view_others` or `bank.withdraw.accept`. */
  global?: boolean;
  sort?: 'created_at' | 'amount' | 'status' | 'to_username';
  order?: 'asc' | 'desc';
}

export async function transactions(api: ActorApi, query: TransactionQuery): Promise<Page<TransactionView>> {
  const data = await api.get<Page<TransactionView> | TransactionView[]>('api/bank/transactions', { ...query });
  if (Array.isArray(data)) {
    return { items: data, total_items: data.length, total_pages: 1, current_page: 1, limit: data.length };
  }
  return { ...data, items: data.items ?? [], total_pages: Math.max(1, data.total_pages ?? 1) };
}

/** The credits a member may request: `pending` and `rejected` rows, oldest first. */
export async function requestableCredits(api: ActorApi): Promise<TransactionView[]> {
  const [pending, rejected] = await Promise.all(
    (['pending', 'rejected'] as const).map((status) =>
      transactions(api, { status, page: 1, limit: 100, sort: 'created_at', order: 'asc' }),
    ),
  );
  return [...pending.items, ...rejected.items];
}

export function requestWithdrawal(api: ActorApi, body: WithdrawRequest): Promise<TransactionView[]> {
  return api.post<TransactionView[]>('api/bank/transactions/withdraw', body);
}

export function acceptWithdrawal(api: ActorApi, transactionId: number): Promise<TransactionView[]> {
  return api.post<TransactionView[]>('api/bank/transactions/withdraw/accept', { transaction_ids: [transactionId] });
}

export function rejectWithdrawal(api: ActorApi, transactionId: number): Promise<TransactionView[]> {
  return api.post<TransactionView[]>('api/bank/transactions/withdraw/reject', { transaction_ids: [transactionId] });
}

/** The withdrawal requests awaiting a decision, newest first. */
export function requestedWithdrawals(api: ActorApi, limit = 100, page = 1): Promise<Page<TransactionView>> {
  return transactions(api, { global: true, status: 'requested', page, limit, sort: 'created_at', order: 'desc' });
}

export function createTransaction(api: ActorApi, body: CreateTransactionRequest): Promise<TransactionView> {
  return api.post<TransactionView>('api/bank/transactions', body);
}

export function updateTransaction(api: ActorApi, id: number, body: UpdateTransactionRequest): Promise<TransactionView> {
  return api.patch<TransactionView>(`api/bank/transactions/${id}`, body);
}

export async function deleteTransaction(api: ActorApi, id: number): Promise<void> {
  await api.delete(`api/bank/transactions/${id}`);
}

/**
 * The Discord id of a member by local user id, to mention and DM them. `null` when unknown or
 * unreadable: it only decorates the message, so it never fails the action.
 */
export async function memberDiscordId(api: ActorApi, userId: number): Promise<string | null> {
  try {
    const roles = await api.get<{ discord_id?: string | null }>(`api/users/${userId}/roles`);
    return typeof roles.discord_id === 'string' && /^\d{17,20}$/.test(roles.discord_id) ? roles.discord_id : null;
  } catch {
    return null;
  }
}
