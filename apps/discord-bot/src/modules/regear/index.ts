import { defineCommand, defineComponent, defineModule, int, member, perm, type BaseCtx, type ComponentCtx } from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import { memberDiscordId } from '../bank/api.js';
import { memberLabel } from '../bank/view.js';
import {
  RECENT_DAYS,
  acceptAtEstimate,
  getDeath,
  myBudget,
  myDeaths,
  pendingRequests,
  rejectRequest,
  requestRegear,
  type DeathView,
} from './api.js';
import {
  QUEUE_PAGE_SIZE,
  REJECT_FIELDS,
  decidedView,
  decisionDmView,
  goneView,
  queueView,
  rejectConfirmCopy,
  rejectFormView,
  rejectMissingView,
  rejectNote,
  requestView,
  requestedView,
  type Decision,
  type Unavailable,
} from './view.js';

/** Requesting a regear for one's own death. */
const REQUEST = perm('regear.request');
/** Approving and rejecting requests. */
const ADJUDICATE = perm('regear.adjudicate');

const DAY_MS = 24 * 60 * 60 * 1000;

// ── Request ─────────────────────────────────────────────────────────────────

/** The death picker on the `/regear` panel. */
export const regearRequest = defineComponent({
  id: 'regear:request',
  module: 'regears',
  kind: 'select',
  params: {},
  access: REQUEST,
  ackMode: 'update',
  run: async (ctx) => requestedView(ctx.ui, await requestRegear(ctx.api, Number(ctx.values[0]))),
});

/**
 * The member's deaths of the last {@link RECENT_DAYS} days, split into those they may request
 * now and those they cannot, with the reason. With no credit left nothing is requestable. The
 * staff also get the button to the queue, with its size.
 */
async function requestMessage(ctx: BaseCtx, staff: boolean): Promise<UiMessage> {
  const [deaths, budget, queue] = await Promise.all([
    myDeaths(ctx.api),
    myBudget(ctx.api),
    staff ? pendingRequests(ctx.api, 1) : Promise.resolve(null),
  ]);
  const since = Date.now() - RECENT_DAYS * DAY_MS;
  const recent = deaths.items.filter((death) => Date.parse(death.killed_at) >= since);
  const hasCredit = budget.weekly_balance + budget.bonus_balance > 0;
  const requestable: DeathView[] = [];
  const unavailable: { death: DeathView; reason: Unavailable }[] = [];
  for (const death of recent) {
    if (death.status === 'available') {
      if (hasCredit) requestable.push(death);
      else unavailable.push({ death, reason: 'budget' });
    } else {
      unavailable.push({ death, reason: death.status });
    }
  }
  return requestView(ctx.ui, {
    requestable,
    unavailable,
    budget,
    selectId: regearRequest.encode({}),
    queue: queue ? { count: queue.total_items ?? queue.items.length, id: regearQueue.encode({ page: 1 }) } : undefined,
  });
}

// ── Staff: the queue ────────────────────────────────────────────────────────

async function queueMessage(ctx: BaseCtx, page: number): Promise<UiMessage> {
  const current = Math.max(1, page);
  let queue = await pendingRequests(ctx.api, QUEUE_PAGE_SIZE, current);
  let shown = current;
  // Deciding the last request of the last page leaves that page empty: show the one before.
  if (queue.items.length === 0 && current > 1) {
    shown = Math.max(1, queue.total_pages);
    queue = await pendingRequests(ctx.api, QUEUE_PAGE_SIZE, shown);
  }
  return queueView(ctx.ui, {
    items: queue.items,
    total: queue.total_items ?? queue.items.length,
    page: shown,
    pages: queue.total_pages,
    approveId: (id) => regearApprove.encode({ id }),
    rejectId: (id) => regearReject.encode({ id }),
    pageId: (p) => regearQueue.encode({ page: p }),
  });
}

/** "⏳ To approve · N" on the panel, the queue's pages and "⏭️ Next" after a decision. */
export const regearQueue = defineComponent({
  id: 'regear:queue',
  module: 'regears',
  kind: 'button',
  params: { page: int() },
  access: ADJUDICATE,
  ackMode: 'update',
  run: async (ctx, { page }) => queueMessage(ctx, page),
});

// ── Staff: decisions ────────────────────────────────────────────────────────

/** `https://discord.com/channels/…` of the applications panel, where tickets are opened. */
async function ticketUrl(ctx: BaseCtx): Promise<string | undefined> {
  if (!ctx.caps.module('applications')?.enabled) return undefined;
  try {
    const settings = await ctx.settings.read();
    const channel = settings.discord_applications_channel_id;
    if (!channel) return undefined;
    const message = settings.discord_applications_panel_message_id;
    return `https://discord.com/channels/${ctx.guildId}/${channel}${message ? `/${message}` : ''}`;
  } catch {
    return undefined;
  }
}

/**
 * Tells the member the outcome by DM, in the server's language. Best effort: closed DMs never
 * undo or hide the decision. `null` when their Discord id is unknown.
 */
async function decided(ctx: BaseCtx, death: DeathView, decision: Decision): Promise<UiMessage> {
  const discordId = death.user_id ? await memberDiscordId(ctx.api, death.user_id) : null;
  let dmSent: boolean | null = null;
  if (discordId) {
    const links =
      decision === 'approved'
        ? { withdrawUrl: ctx.caps.module('bank')?.enabled ? ctx.uiPublic.deepLink('/bank') : undefined }
        : { ticketUrl: await ticketUrl(ctx) };
    dmSent = await ctx.dm(discordId, decisionDmView(ctx.uiPublic, { death, decision, ...links }));
  }
  return decidedView(ctx.ui, {
    death,
    decision,
    member: memberLabel(ctx.ui, discordId, death.player_name),
    dmSent,
    nextId: regearQueue.encode({ page: 1 }),
  });
}

/** Approves a pending request at its estimate, as the officer who asked. */
async function approve(ctx: BaseCtx, deathId: number): Promise<UiMessage> {
  const death = await getDeath(ctx.api, deathId);
  if (death.status !== 'pending') return goneView(ctx.ui, regearQueue.encode({ page: 1 }));
  return decided(ctx, await acceptAtEstimate(ctx.api, death), 'approved');
}

async function reject(ctx: BaseCtx, deathId: number, note: string): Promise<UiMessage> {
  const death = await getDeath(ctx.api, deathId);
  if (death.status !== 'pending') return goneView(ctx.ui, regearQueue.encode({ page: 1 }));
  return decided(ctx, await rejectRequest(ctx.api, deathId, note), 'rejected');
}

/** "✅ Approve" beside a request in the queue (also on queues posted before the panel). */
export const regearApprove = defineComponent({
  id: 'regear:approve',
  module: 'regears',
  kind: 'button',
  params: { id: int() },
  access: ADJUDICATE,
  ackMode: 'reply',
  run: async (ctx, { id }) => approve(ctx, id),
});

/** "✖ Reject" beside a request in the queue: asks for the reason. */
export const regearReject = defineComponent({
  id: 'regear:reject',
  module: 'regears',
  kind: 'button',
  params: { id: int() },
  access: ADJUDICATE,
  ackMode: 'modal',
  run: async (ctx, { id }) => {
    await ctx.showModal(rejectFormView(ctx.ui, { customId: regearRejectForm.encode({ id }), id }));
  },
});

/** The note the member reads, from the form: the picked reason (server language) and the details. */
function formNote(ctx: ComponentCtx): string | null {
  const [reason] = ctx.fields?.getStringSelectValues(REJECT_FIELDS.reason) ?? [];
  let details = '';
  try {
    details = ctx.fields?.getTextInputValue(REJECT_FIELDS.details) ?? '';
  } catch {
    // An empty optional field may be missing from the submission.
  }
  return rejectNote(ctx.tPublic, reason, details);
}

/** The rejection form; the request is rejected only after the officer confirms. */
export const regearRejectForm = defineComponent({
  id: 'regear:reject-form',
  module: 'regears',
  kind: 'modal',
  params: { id: int() },
  access: ADJUDICATE,
  ackMode: 'reply',
  confirm: { render: (ctx, { id }) => rejectConfirmCopy(ctx.t, id, formNote(ctx)) },
  run: async (ctx, { id }) => {
    const note = formNote(ctx);
    if (!note) return rejectMissingView(ctx.ui);
    return reject(ctx, id, note);
  },
});

// ── Command ─────────────────────────────────────────────────────────────────

/**
 * `/regear`: the panel. A member with `regear.request` gets their recent deaths and the picker;
 * the staff (`regear.adjudicate`) also get the queue, or only the queue without the request
 * permission. Anyone else is refused by the command rule, before any read.
 */
export const regearCommand = defineCommand({
  name: 'regear',
  module: 'regears',
  description: 'regear.command.description',
  access: perm('regear.request', 'regear.adjudicate'),
  run: async (ctx) => {
    const [mayRequest, staff] = await Promise.all([ctx.can(REQUEST), ctx.can(ADJUDICATE)]);
    if (mayRequest) return requestMessage(ctx, staff);
    return queueMessage(ctx, 1);
  },
});

export const regearModule = defineModule({
  key: 'regears',
  commands: [regearCommand],
  components: [regearRequest, regearQueue, regearApprove, regearReject, regearRejectForm],
});
