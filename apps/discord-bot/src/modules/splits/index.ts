import { resolveInternalUserId } from '../../api/resolve-user.js';
import {
  choice,
  defineCommand,
  defineComponent,
  defineModule,
  describe,
  int,
  oneOf,
  ownerOr,
  perm,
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
  getSplit,
  islands,
  isSplitStatus,
  listSplits,
  removeParticipant,
  splitOwner,
  type ClosingStatus,
  type SplitDetail,
  type SplitStatus,
} from './api.js';
import {
  CREATE_FIELDS,
  closedView,
  createFormView,
  createInvalidView,
  createdView,
  detailView,
  listView,
  noIslandsView,
  notMemberView,
  participantDoneView,
  participantsView,
  statusConfirmCopy,
  statusDoneView,
} from './view.js';

const VIEW = perm('splits.view');
const CREATE = perm('splits.create');
/** Who may change a split besides its author (the site's `canActOnSplit`). */
const EDIT = 'splits.edit';
const OWNER_HINT = { ownerHint: ['splits.create'] } as const;

/** The author or `splits.edit`, for a command naming the split in its `id` option. */
const ownerOrEditByOption = ownerOr(EDIT, ({ api, options }) => splitOwner(api, options?.getInteger('id') ?? null), OWNER_HINT);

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

// ── List and detail ─────────────────────────────────────────────────────────

const LIST_FILTERS = ['all', ...SPLIT_STATUSES] as const;
type ListFilter = (typeof LIST_FILTERS)[number];

/** Page buttons of `/split list`. */
export const splitPage = defineComponent({
  id: 'split:page',
  module: 'splits',
  kind: 'button',
  params: { status: oneOf(LIST_FILTERS), page: int() },
  access: VIEW,
  ackMode: 'update',
  run: async (ctx, { status, page }) => listMessage(ctx, status, page),
});

/** "Open a split…" under `/split list`. */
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
  const list = await listSplits(ctx.api, { page: current, status });
  return listView(ctx.ui, {
    items: list.items,
    total: list.total_items ?? list.items.length,
    page: current,
    pages: list.total_pages,
    pageId: (p) => splitPage.encode({ status: filter, page: p }),
    openId: splitOpen.encode({}),
  });
}

function detailMessage(ctx: BaseCtx, split: SplitDetail): UiMessage {
  const statusIds: Partial<Record<ClosingStatus, string>> = {};
  if (canEdit(ctx, split)) {
    for (const status of openStatuses(split)) statusIds[status] = splitStatus.encode({ id: split.id, status });
  }
  return detailView(ctx.ui, { split, statusIds, participantsId: splitParticipants.encode({ id: split.id }) });
}

/** "Participants" on the detail. */
export const splitParticipants = defineComponent({
  id: 'split:participants',
  module: 'splits',
  kind: 'button',
  params: { id: int() },
  access: VIEW,
  ackMode: 'reply',
  run: async (ctx, { id }) => {
    const split = await getSplit(ctx.api, id);
    return participantsView(ctx.ui, split, canEdit(ctx, split));
  },
});

// ── Status ──────────────────────────────────────────────────────────────────

async function changeStatus(ctx: BaseCtx, id: number, status: ClosingStatus): Promise<UiMessage> {
  const split = await getSplit(ctx.api, id);
  if (!openStatuses(split).includes(status)) return closedView(ctx.ui, split);
  return statusDoneView(ctx.ui, await closeSplit(ctx.api, id, status));
}

/** "Mark completed", "Mark lost" and "Not completed" on the detail: the author or `splits.edit`. */
export const splitStatus = defineComponent({
  id: 'split:status',
  module: 'splits',
  kind: 'button',
  params: { id: int(), status: oneOf(CLOSING_STATUSES) },
  access: ownerOr<{ id: number; status: ClosingStatus }>(EDIT, ({ api, params }) => splitOwner(api, params.id), OWNER_HINT),
  ackMode: 'reply',
  confirm: { render: (ctx, { id, status }) => statusConfirmCopy(ctx.t, id, status) },
  run: async (ctx, { id, status }) => changeStatus(ctx, id, status),
});

// ── Create ──────────────────────────────────────────────────────────────────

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
    const value = parseAmount(fields?.getTextInputValue(CREATE_FIELDS.value) ?? '');
    const rawRepairs = fields?.getTextInputValue(CREATE_FIELDS.repairs)?.trim() ?? '';
    const repairs = rawRepairs ? parseAmount(rawRepairs) : null;
    const rawEvent = fields?.getTextInputValue(CREATE_FIELDS.event)?.trim().replace(/^#/, '') ?? '';
    const eventId = rawEvent ? Number(rawEvent) : null;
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
    return createdView(ctx.ui, { id: created.id, fromEvent: eventId !== null });
  },
});

// ── Command ─────────────────────────────────────────────────────────────────

const STATUS_FILTER_CHOICES = SPLIT_STATUSES.map((s) => choice(s, `split.status.${s}`));
const CLOSING_CHOICES = CLOSING_STATUSES.map((s) => choice(s, `split.statusChoice.${s}`));

function closingStatus(value: string | null | undefined): ClosingStatus | null {
  return (CLOSING_STATUSES as readonly string[]).includes(value ?? '') ? (value as ClosingStatus) : null;
}

export const splitCommand = defineCommand({
  name: 'split',
  module: 'splits',
  description: 'split.command.description',
  subcommands: {
    list: {
      description: 'split.list.description',
      access: VIEW,
      options: (b) =>
        b.addStringOption((o) => describe(o.setName('status').addChoices(...STATUS_FILTER_CHOICES), 'split.list.options.status')),
      run: async (ctx) => {
        const status = ctx.options?.getString('status');
        return listMessage(ctx, isSplitStatus(status) ? status : 'all', 1);
      },
    },
    view: {
      description: 'split.view.description',
      access: VIEW,
      options: (b) => b.addIntegerOption((o) => describe(o.setName('id').setRequired(true).setMinValue(1), 'split.view.options.id')),
      run: async (ctx) => detailMessage(ctx, await getSplit(ctx.api, ctx.options!.getInteger('id', true))),
    },
    status: {
      description: 'split.statusChange.description',
      access: ownerOrEditByOption,
      deniedTitle: 'split.denied',
      options: (b) =>
        b
          .addIntegerOption((o) => describe(o.setName('id').setRequired(true).setMinValue(1), 'split.statusChange.options.id'))
          .addStringOption((o) =>
            describe(o.setName('status').setRequired(true).addChoices(...CLOSING_CHOICES), 'split.statusChange.options.status'),
          ),
      confirm: {
        render: (ctx) =>
          statusConfirmCopy(ctx.t, ctx.options!.getInteger('id', true), closingStatus(ctx.options!.getString('status')) ?? 'completed'),
      },
      run: async (ctx) => {
        const status = closingStatus(ctx.options!.getString('status'));
        if (!status) return createInvalidView(ctx.ui);
        return changeStatus(ctx, ctx.options!.getInteger('id', true), status);
      },
    },
    participant: {
      description: 'split.participants.description',
      access: ownerOrEditByOption,
      deniedTitle: 'split.denied',
      options: (b) =>
        b
          .addIntegerOption((o) => describe(o.setName('id').setRequired(true).setMinValue(1), 'split.participants.options.id'))
          .addUserOption((o) => describe(o.setName('user').setRequired(true), 'split.participants.options.user'))
          .addStringOption((o) =>
            describe(
              o.setName('action').addChoices(choice('add', 'split.participants.action.add'), choice('remove', 'split.participants.action.remove')),
              'split.participants.options.action',
            ),
          )
          .addNumberOption((o) =>
            describe(o.setName('weight').setMinValue(0.01).setMaxValue(1000), 'split.participants.options.weight'),
          ),
      run: async (ctx) => {
        const options = ctx.options!;
        const id = options.getInteger('id', true);
        const target = options.getUser('user', true);
        const action = options.getString('action') === 'remove' ? 'remove' : 'add';
        const userId = await resolveInternalUserId(ctx.api, target, options.getMember('user') != null);
        if (userId === null) return notMemberView(ctx.ui, target.id);
        const split =
          action === 'remove'
            ? ((await removeParticipant(ctx.api, id, userId)) ?? (await getSplit(ctx.api, id)))
            : await addParticipant(ctx.api, id, userId, String(options.getNumber('weight') ?? 1));
        return participantDoneView(ctx.ui, { action, discordId: target.id, split });
      },
    },
    create: {
      description: 'split.create.description',
      access: CREATE,
      ack: 'modal',
      run: async (ctx) => {
        const available = await islands(ctx.api);
        if (!available.some((island) => island.tabs.length > 0)) return noIslandsView(ctx.ui);
        await ctx.showModal(createFormView(ctx.ui, { customId: splitCreateForm.encode({}), islands: available }));
      },
    },
  },
});

export const splitsModule = defineModule({
  key: 'splits',
  commands: [splitCommand],
  components: [splitPage, splitOpen, splitParticipants, splitStatus, splitCreateForm],
});
