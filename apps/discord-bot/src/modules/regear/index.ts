import { defineCommand, defineComponent, defineModule, describe, int, perm, type BaseCtx } from '../../framework/index.js';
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
  MAX_LISTED,
  REJECT_FIELDS,
  decidedView,
  decisionDmView,
  goneView,
  listView,
  rejectConfirmCopy,
  rejectFormView,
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

/** The picker under `/regear request`: the death to refund. */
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
 * now and those they cannot, with the reason. With no credit left nothing is requestable.
 */
async function requestMessage(ctx: BaseCtx): Promise<UiMessage> {
  const [deaths, budget] = await Promise.all([myDeaths(ctx.api), myBudget(ctx.api)]);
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
  return requestView(ctx.ui, { requestable, unavailable, budget, selectId: regearRequest.encode({}) });
}

// ── Staff: decisions ────────────────────────────────────────────────────────

/**
 * Tells the member the outcome by DM, in the server's language. Best effort: closed DMs never
 * undo or hide the decision. `null` when their Discord id is unknown.
 */
async function decided(ctx: BaseCtx, death: DeathView, decision: Decision): Promise<UiMessage> {
  const discordId = death.user_id ? await memberDiscordId(ctx.api, death.user_id) : null;
  const dmSent = discordId ? await ctx.dm(discordId, decisionDmView(ctx.uiPublic, { death, decision })) : null;
  return decidedView(ctx.ui, { death, decision, member: memberLabel(ctx.ui, discordId, death.player_name), dmSent });
}

/** Approves a pending request at its estimate, as the officer who asked. */
async function approve(ctx: BaseCtx, deathId: number): Promise<UiMessage> {
  const death = await getDeath(ctx.api, deathId);
  if (death.status !== 'pending') return goneView(ctx.ui);
  return decided(ctx, await acceptAtEstimate(ctx.api, death), 'approved');
}

async function reject(ctx: BaseCtx, deathId: number, reason: string): Promise<UiMessage> {
  const death = await getDeath(ctx.api, deathId);
  if (death.status !== 'pending') return goneView(ctx.ui);
  return decided(ctx, await rejectRequest(ctx.api, deathId, reason), 'rejected');
}

/** "Approve" beside a request in `/regear list`. */
export const regearApprove = defineComponent({
  id: 'regear:approve',
  module: 'regears',
  kind: 'button',
  params: { id: int() },
  access: ADJUDICATE,
  ackMode: 'reply',
  run: async (ctx, { id }) => approve(ctx, id),
});

/** "Reject" beside a request in `/regear list`: asks for the reason. */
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

/** The rejection form; the request is rejected only after the officer confirms. */
export const regearRejectForm = defineComponent({
  id: 'regear:reject-form',
  module: 'regears',
  kind: 'modal',
  params: { id: int() },
  access: ADJUDICATE,
  ackMode: 'reply',
  confirm: { render: (ctx, { id }) => rejectConfirmCopy(ctx.t, id) },
  run: async (ctx, { id }) => reject(ctx, id, ctx.fields?.getTextInputValue(REJECT_FIELDS.reason)?.trim() ?? ''),
});

// ── Command ─────────────────────────────────────────────────────────────────

export const regearCommand = defineCommand({
  name: 'regear',
  module: 'regears',
  description: 'regear.command.description',
  subcommands: {
    request: {
      description: 'regear.request.description',
      access: REQUEST,
      run: async (ctx) => requestMessage(ctx),
    },
    list: {
      description: 'regear.list.description',
      access: ADJUDICATE,
      run: async (ctx) => {
        const queue = await pendingRequests(ctx.api, MAX_LISTED);
        return listView(ctx.ui, {
          items: queue.items,
          total: queue.total_items ?? queue.items.length,
          approveId: (id) => regearApprove.encode({ id }),
          rejectId: (id) => regearReject.encode({ id }),
        });
      },
    },
    approve: {
      description: 'regear.approve.description',
      access: ADJUDICATE,
      options: (b) =>
        b.addIntegerOption((o) => describe(o.setName('id').setRequired(true).setMinValue(1), 'regear.approve.options.id')),
      run: async (ctx) => approve(ctx, ctx.options!.getInteger('id', true)),
    },
    reject: {
      description: 'regear.reject.description',
      access: ADJUDICATE,
      options: (b) =>
        b
          .addIntegerOption((o) => describe(o.setName('id').setRequired(true).setMinValue(1), 'regear.reject.options.id'))
          .addStringOption((o) =>
            describe(o.setName('reason').setRequired(true).setMinLength(1).setMaxLength(500), 'regear.reject.options.reason'),
          ),
      confirm: { render: (ctx) => rejectConfirmCopy(ctx.t, ctx.options!.getInteger('id', true)) },
      run: async (ctx) => {
        const options = ctx.options!;
        return reject(ctx, options.getInteger('id', true), options.getString('reason', true).trim());
      },
    },
  },
});

export const regearModule = defineModule({
  key: 'regears',
  commands: [regearCommand],
  components: [regearRequest, regearApprove, regearReject, regearRejectForm],
});
