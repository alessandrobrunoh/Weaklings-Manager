import type { ApplicationCommandOptionChoiceData } from 'discord.js';
import {
  defineCommand,
  defineComponent,
  defineModule,
  describe,
  int,
  oneOf,
  ownerOr,
  perm,
  type AutocompleteCtx,
  type BaseCtx,
} from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import { parseAmount } from '../bank/amount.js';
import {
  CLOSING_STATUSES,
  SPLIT_STATUSES,
  addParticipant,
  closeSplit,
  createSplit,
  ensureMember,
  getSplit,
  islands,
  listSplits,
  recentEvents,
  removeParticipant,
  splitChoices,
  splitOwner,
  type ClosingStatus,
  type SplitDetail,
  type SplitStatus,
  type SplitSummary,
} from './api.js';
import { participantLabel, splitContext, statusLabel } from './forum.js';
import {
  CREATE_FIELDS,
  CURRENT_STATUS,
  NO_EVENT,
  WEIGHT_FIELD,
  closedView,
  createFormView,
  createInvalidView,
  createdView,
  detailView,
  listView,
  noIslandsView,
  participantsView,
  rosterNotice,
  statusConfirmCopy,
  statusDoneView,
  unchangedConfirmCopy,
  weightDoneView,
  weightFormView,
  weightInvalidView,
  type ListFilter,
} from './view.js';

const VIEW = perm('splits.view');
const CREATE = perm('splits.create');
/** Who may change a split besides its author (the site's `canActOnSplit`). */
const EDIT = 'splits.edit';
const OWNER_HINT = { ownerHint: ['splits.create'] } as const;

/** The author or `splits.edit`, for a component naming the split in its `id` param. */
function ownerOrEdit<P extends { id: number }>() {
  return ownerOr<P>(EDIT, ({ api, params }) => splitOwner(api, params.id), OWNER_HINT);
}

/** Whether the member may change this split: its author or `splits.edit`. */
function canEdit(ctx: BaseCtx, split: Pick<SplitDetail, 'created_by_id'>): boolean {
  return ctx.caps.has(EDIT) || split.created_by_id === ctx.caps.userId;
}

/** The statuses a split can still move to from Discord (none once closed, archived or a copy). */
function openStatuses(split: SplitDetail): ClosingStatus[] {
  if (split.archived_at || split.origin_read_only) return [];
  if (split.status === 'pending') return [...CLOSING_STATUSES];
  if (split.status === 'awaiting_event') return ['lost', 'not_completed'];
  return [];
}

/** Whether participants can still be added or removed: an open split that is not a copy. */
function rosterOpen(split: SplitDetail): boolean {
  return !split.archived_at && !split.origin_read_only && (split.status === 'pending' || split.status === 'awaiting_event');
}

// ── List ────────────────────────────────────────────────────────────────────

const LIST_FILTERS = ['all', ...SPLIT_STATUSES] as const;

function asFilter(value: string | null | undefined): ListFilter {
  return (LIST_FILTERS as readonly string[]).includes(value ?? '') ? (value as ListFilter) : 'all';
}

/** Page buttons of the list. */
export const splitPage = defineComponent({
  id: 'split:page',
  module: 'splits',
  kind: 'button',
  params: { status: oneOf(LIST_FILTERS), page: int() },
  access: VIEW,
  ackMode: 'update',
  run: async (ctx, { status, page }) => listMessage(ctx, status, page),
});

/** "Filter by status…" under the list. */
export const splitFilter = defineComponent({
  id: 'split:filter',
  module: 'splits',
  kind: 'select',
  params: {},
  access: VIEW,
  ackMode: 'update',
  run: async (ctx) => listMessage(ctx, asFilter(ctx.values[0]), 1),
});

/** "Open a split…" under the list. */
export const splitOpen = defineComponent({
  id: 'split:open',
  module: 'splits',
  kind: 'select',
  params: {},
  access: VIEW,
  ackMode: 'reply',
  run: async (ctx) => detailMessage(ctx, await getSplit(ctx.api, Number(ctx.values[0]))),
});

async function listMessage(ctx: BaseCtx, filter: ListFilter, page: number): Promise<UiMessage> {
  const current = Math.max(1, page);
  const status: SplitStatus | undefined = filter === 'all' ? undefined : filter;
  const [list, mayCreate] = await Promise.all([listSplits(ctx.api, { page: current, status }), ctx.can(CREATE)]);
  return listView(ctx.ui, {
    items: list.items,
    total: list.total_items ?? list.items.length,
    page: current,
    pages: list.total_pages,
    filter,
    pageId: (p) => splitPage.encode({ status: filter, page: p }),
    openId: splitOpen.encode({}),
    filterId: splitFilter.encode({}),
    newId: mayCreate ? splitNew.encode({}) : undefined,
  });
}

// ── Detail ──────────────────────────────────────────────────────────────────

function detailMessage(ctx: BaseCtx, split: SplitDetail, notice?: string): UiMessage {
  const editable = canEdit(ctx, split);
  const statuses = editable ? openStatuses(split) : [];
  return detailView(ctx.ui, {
    split,
    statuses,
    statusPickId: statuses.length > 0 ? splitStatusPick.encode({ id: split.id }) : undefined,
    addId: editable && rosterOpen(split) ? splitAdd.encode({ id: split.id, view: 'detail' }) : undefined,
    participantsId: splitParticipants.encode({ id: split.id }),
    notice,
  });
}

/** "🧾 Open the split" after the creation. */
export const splitShow = defineComponent({
  id: 'split:show',
  module: 'splits',
  kind: 'button',
  params: { id: int() },
  access: VIEW,
  ackMode: 'update',
  run: async (ctx, { id }) => detailMessage(ctx, await getSplit(ctx.api, id)),
});

// ── Participants ────────────────────────────────────────────────────────────

function participantsMessage(ctx: BaseCtx, split: SplitDetail, page: number, notice?: string): UiMessage {
  const editable = canEdit(ctx, split) && rosterOpen(split);
  const id = split.id;
  return participantsView(ctx.ui, {
    split,
    page,
    pageId: (p) => splitMembersPage.encode({ id, page: p }),
    addId: editable ? splitAdd.encode({ id, view: 'members' }) : undefined,
    removeId: editable ? splitRemove.encode({ id, page }) : undefined,
    weightId: editable ? splitWeightPick.encode({ id }) : undefined,
    notice,
  });
}

/** "👥 Participants and shares" on the detail and "👥 Shares" on the forum post: privately. */
export const splitParticipants = defineComponent({
  id: 'split:participants',
  module: 'splits',
  kind: 'button',
  params: { id: int() },
  access: VIEW,
  ackMode: 'reply',
  run: async (ctx, { id }) => participantsMessage(ctx, await getSplit(ctx.api, id), 1),
});

/** "➕ Add participants" on a forum post without participants: the author or `splits.edit`. */
export const splitRoster = defineComponent({
  id: 'split:roster',
  module: 'splits',
  kind: 'button',
  params: { id: int() },
  access: ownerOrEdit<{ id: number }>(),
  deniedTitle: 'split.denied',
  ackMode: 'reply',
  run: async (ctx, { id }) => participantsMessage(ctx, await getSplit(ctx.api, id), 1),
});

/** Page buttons of the participants card. */
export const splitMembersPage = defineComponent({
  id: 'split:members',
  module: 'splits',
  kind: 'button',
  params: { id: int(), page: int() },
  access: VIEW,
  ackMode: 'update',
  run: async (ctx, { id, page }) => participantsMessage(ctx, await getSplit(ctx.api, id), page),
});

/** The Discord username of a picked member, when the server cache knows it (for new rows). */
function cachedUsername(ctx: BaseCtx, discordId: string): string | undefined {
  const guild = ctx.guild as { members?: { cache?: { get(id: string): { user?: { username?: string } } | undefined } } } | null;
  return guild?.members?.cache?.get(discordId)?.user?.username;
}

/**
 * "➕ Add participants…" (Discord's member picker) on the detail, the participants card and the
 * creation reply. Members already in the split keep their weight; the message is redrawn in place.
 */
export const splitAdd = defineComponent({
  id: 'split:add',
  module: 'splits',
  kind: 'select',
  params: { id: int(), view: oneOf(['detail', 'members'] as const) },
  access: ownerOrEdit<{ id: number; view: 'detail' | 'members' }>(),
  deniedTitle: 'split.denied',
  ackMode: 'update',
  run: async (ctx, { id, view }) => {
    let split = await getSplit(ctx.api, id);
    if (!rosterOpen(split)) return closedView(ctx.ui, split);
    const present = new Set(split.participants.map((p) => p.discord_id).filter(Boolean));
    const added: string[] = [];
    const already: string[] = [];
    const failed: string[] = [];
    for (const discordId of ctx.values) {
      const who = ctx.ui.mention.user(discordId);
      if (present.has(discordId)) {
        already.push(who);
        continue;
      }
      const userId = await ensureMember(ctx.api, discordId, cachedUsername(ctx, discordId));
      if (userId === null) {
        failed.push(who);
        continue;
      }
      split = await addParticipant(ctx.api, id, userId, '1');
      present.add(discordId);
      added.push(who);
    }
    const notice = rosterNotice(ctx.t, { added, already, failed });
    return view === 'detail' ? detailMessage(ctx, split, notice) : participantsMessage(ctx, split, 1, notice);
  },
});

/** "➖ Remove participants…": a multi-select of the page's participants. */
export const splitRemove = defineComponent({
  id: 'split:remove',
  module: 'splits',
  kind: 'select',
  params: { id: int(), page: int() },
  access: ownerOrEdit<{ id: number; page: number }>(),
  deniedTitle: 'split.denied',
  ackMode: 'update',
  run: async (ctx, { id, page }) => {
    let split = await getSplit(ctx.api, id);
    if (!rosterOpen(split)) return closedView(ctx.ui, split);
    const removed: string[] = [];
    for (const value of ctx.values) {
      const userId = Number(value);
      const participant = split.participants.find((p) => p.user_id === userId);
      if (!participant) continue;
      split = (await removeParticipant(ctx.api, id, userId)) ?? split;
      removed.push(participantLabel(ctx.ui, participant));
    }
    if (removed.length > 0) split = await getSplit(ctx.api, id);
    return participantsMessage(ctx, split, page, rosterNotice(ctx.t, { removed }));
  },
});

/** "⚖️ Change a weight…": opens the weight form for the picked participant. */
export const splitWeightPick = defineComponent({
  id: 'split:weight-pick',
  module: 'splits',
  kind: 'select',
  params: { id: int() },
  access: ownerOrEdit<{ id: number }>(),
  deniedTitle: 'split.denied',
  ackMode: 'modal',
  run: async (ctx, { id }) => {
    const [user, weight] = (ctx.values[0] ?? '').split(':');
    const userId = Number(user);
    if (!Number.isInteger(userId) || userId <= 0) return weightInvalidView(ctx.ui);
    await ctx.showModal(weightFormView(ctx.ui, { customId: splitWeightForm.encode({ id, user: userId }), id, weight: Number(weight) || 1 }));
  },
});

/** The weight form: changes one participant's relative weight. */
export const splitWeightForm = defineComponent({
  id: 'split:weight-form',
  module: 'splits',
  kind: 'modal',
  params: { id: int(), user: int() },
  access: ownerOrEdit<{ id: number; user: number }>(),
  deniedTitle: 'split.denied',
  ackMode: 'reply',
  run: async (ctx, { id, user }) => {
    const raw = ctx.fields?.getTextInputValue(WEIGHT_FIELD)?.trim().replace(',', '.') ?? '';
    const weight = Number(raw);
    if (!raw || !Number.isFinite(weight) || weight < 0.01 || weight > 1000) return weightInvalidView(ctx.ui);
    const current = await getSplit(ctx.api, id);
    if (!rosterOpen(current)) return closedView(ctx.ui, current);
    const split = await addParticipant(ctx.api, id, user, String(weight));
    const participant = split.participants.find((p) => p.user_id === user) ?? current.participants.find((p) => p.user_id === user);
    const who = participant ? participantLabel(ctx.ui, participant) : `#${user}`;
    return weightDoneView(ctx.ui, { id, who, weight });
  },
});

// ── Status ──────────────────────────────────────────────────────────────────

function closingStatus(value: string | null | undefined): ClosingStatus | null {
  return (CLOSING_STATUSES as readonly string[]).includes(value ?? '') ? (value as ClosingStatus) : null;
}

async function changeStatus(ctx: BaseCtx, id: number, status: ClosingStatus): Promise<UiMessage> {
  const split = await getSplit(ctx.api, id);
  if (!openStatuses(split).includes(status)) return closedView(ctx.ui, split);
  return statusDoneView(ctx.ui, await closeSplit(ctx.api, id, status));
}

/** "Change status…" on the detail: the author or `splits.edit`, after confirming. */
export const splitStatusPick = defineComponent({
  id: 'split:status-pick',
  module: 'splits',
  kind: 'select',
  params: { id: int() },
  access: ownerOrEdit<{ id: number }>(),
  deniedTitle: 'split.denied',
  ackMode: 'reply',
  confirm: {
    render: (ctx, { id }) => {
      const status = closingStatus(ctx.values[0]);
      return status ? statusConfirmCopy(ctx.t, id, status) : unchangedConfirmCopy(ctx.t, id);
    },
  },
  run: async (ctx, { id }) => {
    const status = closingStatus(ctx.values[0]);
    if (!status) return detailMessage(ctx, await getSplit(ctx.api, id));
    return changeStatus(ctx, id, status);
  },
});

/** The status buttons of detail cards posted before the status select; same rule and prompt. */
export const splitStatus = defineComponent({
  id: 'split:status',
  module: 'splits',
  kind: 'button',
  params: { id: int(), status: oneOf(CLOSING_STATUSES) },
  access: ownerOrEdit<{ id: number; status: ClosingStatus }>(),
  deniedTitle: 'split.denied',
  ackMode: 'reply',
  confirm: { render: (ctx, { id, status }) => statusConfirmCopy(ctx.t, id, status) },
  run: async (ctx, { id, status }) => changeStatus(ctx, id, status),
});

// ── Create ──────────────────────────────────────────────────────────────────

/** Opens the creation form, or says why it cannot (no island yet). */
async function openCreateForm(ctx: BaseCtx): Promise<UiMessage | void> {
  const now = new Date();
  const [available, events] = await Promise.all([islands(ctx.api), recentEvents(ctx.api, now)]);
  if (!available.some((island) => island.tabs.length > 0)) return noIslandsView(ctx.ui);
  await ctx.showModal(createFormView(ctx.ui, { customId: splitCreateForm.encode({}), islands: available, events, now }));
}

/** "➕ New split" under the list. */
export const splitNew = defineComponent({
  id: 'split:new',
  module: 'splits',
  kind: 'button',
  params: {},
  access: CREATE,
  ackMode: 'modal',
  run: async (ctx) => openCreateForm(ctx),
});

/** The creation form. */
export const splitCreateForm = defineComponent({
  id: 'split:create-form',
  module: 'splits',
  kind: 'modal',
  params: {},
  access: CREATE,
  ackMode: 'reply',
  run: async (ctx) => {
    const fields = ctx.fields;
    const [tab] = fields?.getStringSelectValues(CREATE_FIELDS.tab) ?? [];
    const [event] = fields?.getStringSelectValues(CREATE_FIELDS.event) ?? [];
    const value = parseAmount(fields?.getTextInputValue(CREATE_FIELDS.value) ?? '');
    const rawRepairs = fields?.getTextInputValue(CREATE_FIELDS.repairs)?.trim() ?? '';
    const repairs = rawRepairs ? parseAmount(rawRepairs) : null;
    const eventId = event && event !== NO_EVENT ? Number(event) : null;
    const tabId = tab ? Number(tab) : null;
    if (
      (tabId !== null && (!Number.isInteger(tabId) || tabId <= 0)) ||
      value?.kind !== 'amount' ||
      (rawRepairs && repairs?.kind !== 'amount') ||
      (eventId !== null && (!Number.isInteger(eventId) || eventId <= 0))
    ) {
      return createInvalidView(ctx.ui);
    }
    const note = fields?.getTextInputValue(CREATE_FIELDS.note)?.trim() || null;
    const created = await createSplit(ctx.api, {
      island_tab_id: tabId,
      estimated_market_value: String(value.value),
      repair_value: String(repairs?.kind === 'amount' ? repairs.value : 0),
      bags_value: '0',
      event_id: eventId,
      note,
      // An event seeds the roster from its sign-ups; otherwise the author starts alone.
      participants: eventId !== null ? [] : [{ user_id: ctx.caps.userId, weight: '1' }],
    });
    return createdView(ctx.ui, {
      id: created.id,
      fromEvent: eventId !== null,
      addId: splitAdd.encode({ id: created.id, view: 'members' }),
      openId: splitShow.encode({ id: created.id }),
    });
  },
});

// ── Command ─────────────────────────────────────────────────────────────────

/** `#118 · ZvZ Wednesday · Pending`, the autocomplete label. */
function choiceLabel(ctx: AutocompleteCtx, split: SplitSummary): string {
  return Array.from(`#${split.id} · ${splitContext(ctx.t, split)} · ${statusLabel(ctx.t, split.status)}`).slice(0, 100).join('');
}

/** Choices of the `split` option: id or event matches among the newest, then the backend's note/author matches. */
async function splitAutocomplete(ctx: AutocompleteCtx): Promise<ApplicationCommandOptionChoiceData[]> {
  const typed = String(ctx.focused.value ?? '').trim().replace(/^#/, '');
  const { recent, matched } = await splitChoices(ctx.api, typed);
  const needle = typed.toLowerCase();
  const hits = needle
    ? recent.filter((split) => String(split.id).startsWith(needle) || splitContext(ctx.t, split).toLowerCase().includes(needle))
    : recent;
  const seen = new Set<number>();
  const out: ApplicationCommandOptionChoiceData[] = [];
  for (const split of [...hits, ...matched]) {
    if (seen.has(split.id)) continue;
    seen.add(split.id);
    out.push({ name: choiceLabel(ctx, split), value: String(split.id) });
    if (out.length === 25) break;
  }
  return out;
}

/** The split id of an autocomplete pick (`118`) or a typed `#118`; `null` otherwise. */
export function pickedSplitId(value: string | null | undefined): number | null {
  const match = /^#?\s*(\d{1,12})$/.exec(value?.trim() ?? '');
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export const splitCommand = defineCommand({
  name: 'split',
  module: 'splits',
  description: 'split.command.description',
  subcommands: {
    view: {
      description: 'split.view.description',
      access: VIEW,
      options: (b) => b.addStringOption((o) => describe(o.setName('split').setAutocomplete(true).setMaxLength(100), 'split.view.options.split')),
      autocomplete: splitAutocomplete,
      run: async (ctx) => {
        const id = pickedSplitId(ctx.options?.getString('split'));
        if (id === null) return listMessage(ctx, 'all', 1);
        return detailMessage(ctx, await getSplit(ctx.api, id));
      },
    },
    create: {
      description: 'split.create.description',
      access: CREATE,
      ack: 'modal',
      run: async (ctx) => openCreateForm(ctx),
    },
  },
});

export const splitsModule = defineModule({
  key: 'splits',
  commands: [splitCommand],
  components: [
    splitPage,
    splitFilter,
    splitOpen,
    splitShow,
    splitParticipants,
    splitRoster,
    splitMembersPage,
    splitAdd,
    splitRemove,
    splitWeightPick,
    splitWeightForm,
    splitStatusPick,
    splitStatus,
    splitNew,
    splitCreateForm,
  ],
});
