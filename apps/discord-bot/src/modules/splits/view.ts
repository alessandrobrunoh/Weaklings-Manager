import type { APIComponentInMessageActionRow, APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import type { ClosingStatus, RecentEvent, SplitDetail, SplitIsland, SplitStatus, SplitSummary } from './api.js';
import { SPLIT_STATUSES } from './api.js';
import {
  buffNote,
  headline,
  isVoid,
  participantLabel,
  shortDate,
  splitContext,
  statusBadge,
  statusIcon,
  statusLabel,
  statusTone,
} from './forum.js';
import { decimal, netValue } from './money.js';

/** Field ids of the creation form. */
export const CREATE_FIELDS = { tab: 'tab', value: 'value', repairs: 'repairs', event: 'event', note: 'note' } as const;
/** Field id of the weight form. */
export const WEIGHT_FIELD = 'weight';
/** Value of the creation form's "No event" option. */
export const NO_EVENT = 'none';
/** Value of the status select's current status (picking it changes nothing). */
export const CURRENT_STATUS = 'current';

/** Participants per page of the participants card. */
export const PARTICIPANTS_PAGE_SIZE = 20;

/** `#118 · ZvZ Wednesday`. */
function shortTitle(t: Translator, split: Pick<SplitSummary, 'id' | 'event_title'>): string {
  return `#${split.id} · ${splitContext(t, split)}`;
}

// ── List ────────────────────────────────────────────────────────────────────

export type ListFilter = 'all' | SplitStatus;

export interface ListInput {
  items: readonly SplitSummary[];
  total: number;
  page: number;
  pages: number;
  filter: ListFilter;
  pageId: (page: number) => string;
  openId: string;
  filterId: string;
  /** "➕ New split", for members who may create one. */
  newId?: string;
}

/** `/split view` without a split: one page of splits, a select to open one, the filter and the pages. */
export function listView(ui: Kit, input: ListInput): UiMessage {
  const { t } = ui;
  const newButton = input.newId ? ui.button({ label: t('split.list.new'), customId: input.newId, tone: 'primary' }) : null;
  if (input.items.length === 0 && input.page <= 1 && input.filter === 'all') {
    return ui.notice('info', {
      title: t('split.list.emptyTitle'),
      body: t('split.list.emptyBody'),
      icon: false,
      actions: newButton ? [ui.row(newButton)] : undefined,
    });
  }
  const lines = input.items.map((split) =>
    t('split.list.line', {
      id: split.id,
      context: ui.plain(splitContext(t, split), 60),
      icon: statusIcon(split.status),
      total: ui.silver(netValue(split)),
      count: split.participant_count,
      date: ui.ts(split.created_at, 'd'),
    }),
  );
  const actions = [];
  if (input.items.length > 0) {
    actions.push(
      ui.selectRow({
        customId: input.openId,
        placeholder: t('split.list.pick'),
        options: input.items.map((split) => ({
          label: shortTitle(t, split),
          value: String(split.id),
          description: statusBadge(t, split.status),
        })),
      }),
    );
  }
  actions.push(
    ui.selectRow({
      customId: input.filterId,
      placeholder: t('split.list.filter'),
      options: (['all', ...SPLIT_STATUSES] as const).map((status) => ({
        label: status === 'all' ? t('split.filter.all') : `${statusIcon(status)} ${t(`split.filter.${status}`)}`,
        value: status,
        ...(status === input.filter ? { default: true } : {}),
      })),
    }),
  );
  const buttons: APIComponentInMessageActionRow[] = [];
  if (input.pages > 1) buttons.push(...ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId }).components);
  if (newButton) buttons.push(newButton);
  buttons.push(ui.openOnSite('/splits', t('split.site')));
  actions.push(ui.row(...buttons));
  return ui.card({
    tone: 'brand',
    area: t('split.area'),
    title: t('split.list.title', { count: input.total }),
    titleLevel: 2,
    blocks: [ui.separator(), ui.text(lines.length > 0 ? lines.join('\n') : t('split.list.noneWithStatus')), ui.separator()],
    actions,
  });
}

// ── Detail ──────────────────────────────────────────────────────────────────

export interface DetailInput {
  split: SplitDetail;
  /** The status select, when the member may close the split; with the statuses it can move to. */
  statusPickId?: string;
  statuses: readonly ClosingStatus[];
  /** Discord's member picker to add participants, when the member may change the roster. */
  addId?: string;
  participantsId: string;
  /** A small line saying what just changed. */
  notice?: string;
}

/** The detail: the figures, then the status select, the participant picker and the participants. */
export function detailView(ui: Kit, input: DetailInput): UiMessage {
  const { t } = ui;
  const { split } = input;
  const count = t('split.money.heads', { count: split.participants.length });
  const created = t('split.view.created', {
    status: statusBadge(t, split.status),
    user: ui.plain(split.created_by_username, 40),
    date: ui.ts(split.created_at, 'd'),
  });
  const small = isVoid(split.status)
    ? created
    : `${created} · ${t('split.view.fees', { fee: ui.num(decimal(split.fee)), tax: ui.num(decimal(split.market_tax)) })}`;
  const lines = [
    headline(ui, split),
    isVoid(split.status) ? count : `${t('split.money.total', { total: ui.silver(decimal(split.estimated_market_value)) })} · ${count}`,
    `-# ${small}`,
  ];

  const actions = [];
  if (input.statusPickId && input.statuses.length > 0) {
    actions.push(
      ui.selectRow({
        customId: input.statusPickId,
        placeholder: t('split.view.statusPick'),
        options: [
          { label: statusBadge(t, split.status), value: CURRENT_STATUS, default: true },
          ...input.statuses.map((status) => ({ label: statusBadge(t, status), value: status })),
        ],
      }),
    );
  }
  if (input.addId) {
    actions.push(ui.row(ui.userSelect({ customId: input.addId, placeholder: t('split.participants.add'), minValues: 1, maxValues: 25 })));
  }
  actions.push(
    ui.row(
      ui.button({ label: t('split.view.participants'), customId: input.participantsId }),
      ui.openOnSite(`/splits/${split.id}`, t('split.site')),
    ),
  );
  return ui.card({
    tone: statusTone(split.status),
    area: t('split.area'),
    headerExtra: [`#${split.id}`],
    title: `🧾 ${ui.plain(splitContext(t, split), 120)}`,
    titleLevel: 2,
    body: lines.join('\n'),
    blocks: [ui.separator()],
    actions,
    footer: input.notice,
  });
}

// ── Participants ────────────────────────────────────────────────────────────

export interface ParticipantsInput {
  split: SplitDetail;
  page: number;
  pageId: (page: number) => string;
  /** The roster controls, for the author or `splits.edit` while the split is open. */
  addId?: string;
  removeId?: string;
  weightId?: string;
  notice?: string;
}

export function participantPages(split: Pick<SplitDetail, 'participants'>): number {
  return Math.max(1, Math.ceil(split.participants.length / PARTICIPANTS_PAGE_SIZE));
}

/** Who takes part, with weight, share and buffs, one page at a time; the roster controls for editors. */
export function participantsView(ui: Kit, input: ParticipantsInput): UiMessage {
  const { t } = ui;
  const { split } = input;
  const pages = participantPages(split);
  const page = Math.min(Math.max(1, input.page), pages);
  const shown = split.participants.slice((page - 1) * PARTICIPANTS_PAGE_SIZE, page * PARTICIPANTS_PAGE_SIZE);
  const lines = shown.map((p) => {
    const parts = [participantLabel(ui, p), t('split.participants.weight', { weight: ui.num(decimal(p.weight)) })];
    if (p.share_amount !== null && p.share_amount !== undefined) {
      parts.push(t('split.participants.share', { share: ui.silver(decimal(p.share_amount)) }));
    }
    const buffs = buffNote(ui, p);
    return buffs ? `${parts.join(' · ')}\n-# ✨ ${buffs}` : parts.join(' · ');
  });

  const actions = [];
  if (input.addId) {
    actions.push(ui.row(ui.userSelect({ customId: input.addId, placeholder: t('split.participants.add'), minValues: 1, maxValues: 25 })));
  }
  const options = shown.map((p) => ({ label: ui.truncate(p.username, 100), value: String(p.user_id) }));
  if (input.removeId && options.length > 0) {
    actions.push(
      ui.selectRow({ customId: input.removeId, placeholder: t('split.participants.remove'), options, minValues: 1, maxValues: options.length }),
    );
  }
  if (input.weightId && options.length > 0) {
    actions.push(
      ui.selectRow({
        customId: input.weightId,
        placeholder: t('split.participants.weightPick'),
        options: shown.map((p) => ({
          label: ui.truncate(p.username, 100),
          // The form opens straight away, so the current weight travels with the pick.
          value: `${p.user_id}:${decimal(p.weight)}`,
          description: t('split.participants.weight', { weight: ui.num(decimal(p.weight)) }),
        })),
      }),
    );
  }
  if (pages > 1) actions.push(ui.paginator({ page, pages, customId: input.pageId }));
  return ui.card({
    tone: 'brand',
    area: `${t('split.name', { id: split.id })} · ${ui.plain(splitContext(t, split), 60)}`,
    compact: true,
    title: t('split.participants.title', { count: split.participants.length }),
    blocks: [ui.separator(), ui.text(lines.length > 0 ? lines.join('\n') : t('split.forum.none')), ...(actions.length > 0 ? [ui.separator()] : [])],
    actions,
    footer: input.notice,
  });
}

/** The weight form, opened from "⚖️ Change a weight…". */
export function weightFormView(ui: Kit, input: { customId: string; id: number; weight: number }): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(input.customId, t('split.participants.weightTitle', { id: input.id }), [
    ui.textField({
      customId: WEIGHT_FIELD,
      label: t('split.participants.weightLabel'),
      description: t('split.participants.weightHint'),
      value: String(input.weight),
      maxLength: 8,
    }),
  ]);
}

export function weightInvalidView(ui: Kit): UiMessage {
  return ui.notice('warning', { title: ui.t('split.participants.weightInvalidTitle'), body: ui.t('split.participants.weightInvalidBody') });
}

export function weightDoneView(ui: Kit, input: { id: number; who: string; weight: number }): UiMessage {
  return ui.notice('success', {
    title: ui.t('split.participants.weightDone', { user: input.who, id: input.id, weight: ui.num(input.weight) }),
  });
}

// ── Status ──────────────────────────────────────────────────────────────────

export function statusConfirmCopy(t: Translator, id: number, status: ClosingStatus): { title: string; body: string; confirmLabel: string } {
  return {
    title: t(`split.statusChange.confirmTitle.${status}`, { id }),
    body: t(`split.statusChange.confirmBody.${status}`),
    confirmLabel: t(`split.statusChange.confirmButton.${status}`),
  };
}

/** The prompt when the status select is set back to the status the split already has. */
export function unchangedConfirmCopy(t: Translator, id: number): { title: string; body: string; confirmLabel: string } {
  return {
    title: t('split.statusChange.unchangedTitle', { id }),
    body: t('split.statusChange.unchangedBody'),
    confirmLabel: t('split.statusChange.unchangedButton'),
  };
}

export function statusDoneView(ui: Kit, split: Pick<SplitDetail, 'id' | 'status'>): UiMessage {
  const { t } = ui;
  const status = (['completed', 'lost', 'not_completed'] as const).find((s) => s === split.status);
  return ui.card({
    tone: 'success',
    area: t('split.name', { id: split.id }),
    compact: true,
    title: status
      ? t(`split.statusChange.doneTitle.${status}`, { id: split.id })
      : `${statusIcon(split.status)} ${t('split.name', { id: split.id })} · ${statusLabel(t, split.status)}`,
    body: `-# ${t('split.statusChange.doneBody')}`,
    actions: [ui.row(ui.openOnSite(`/splits/${split.id}`, t('split.site')))],
  });
}

export function closedView(ui: Kit, split: Pick<SplitDetail, 'id' | 'status'>): UiMessage {
  return ui.notice('info', {
    title: ui.t('split.statusChange.closedTitle', { id: split.id }),
    body: ui.t('split.statusChange.closedBody', { status: statusLabel(ui.t, split.status) }),
    icon: false,
  });
}

// ── Create ──────────────────────────────────────────────────────────────────

/** One option per island tab, at most 25 (Discord's cap). */
export function tabOptions(t: Translator, islands: readonly SplitIsland[]): Array<{ label: string; value: string }> {
  return islands
    .flatMap((island) =>
      [...island.tabs]
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((tab) => ({
          label: t('split.create.tabOption', { island: island.name, tab: tab.name }),
          value: String(tab.id),
        })),
    )
    .slice(0, 25);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** `today`, `yesterday` or `Dec 3`, in UTC as Albion. */
function relativeDay(ui: Kit, iso: string, now: Date): string {
  const day = (d: Date) => Math.floor(d.getTime() / DAY_MS);
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const diff = day(now) - day(date);
  if (diff === 0) return ui.t('split.create.today');
  if (diff === 1) return ui.t('split.create.yesterday');
  return shortDate(ui.locale, iso);
}

/** One option per recent event, newest first, then "No event"; at most 25. */
export function eventOptions(ui: Kit, events: readonly RecentEvent[], now: Date): Array<{ label: string; value: string }> {
  const options = events.slice(0, 24).map((event) => {
    const when = relativeDay(ui, event.start_time_utc ?? event.event_date_utc ?? '', now);
    return {
      label: ui.t('split.create.eventOption', { title: event.title.trim(), when }),
      value: String(event.id),
    };
  });
  return [...options, { label: ui.t('split.noEvent'), value: NO_EVENT }];
}

export interface CreateFormInput {
  customId: string;
  islands: readonly SplitIsland[];
  /** Recent events the member may read; none when they cannot read events. */
  events: readonly RecentEvent[];
  now: Date;
}

/** The creation form: where the loot is, its value, repairs, the event (picked) and a note. */
export function createFormView(ui: Kit, input: CreateFormInput): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  const tabs = tabOptions(t, input.islands);
  return ui.modal(input.customId, t('split.create.formTitle'), [
    // The tab is optional: a split can wait for one, it only blocks completion.
    ...(tabs.length > 0
      ? [
          ui.selectField(
            t('split.create.tab'),
            { customId: CREATE_FIELDS.tab, placeholder: t('split.create.tab'), options: tabs, minValues: 0, required: false },
            t('split.create.tabHint'),
          ),
        ]
      : []),
    ui.textField({ customId: CREATE_FIELDS.value, label: t('split.create.value'), placeholder: t('split.create.valueHint'), maxLength: 20 }),
    ui.textField({ customId: CREATE_FIELDS.repairs, label: t('split.create.repairs'), placeholder: t('split.create.repairsHint'), maxLength: 20, required: false }),
    ...(input.events.length > 0
      ? [
          ui.selectField(
            t('split.create.event'),
            { customId: CREATE_FIELDS.event, placeholder: t('split.create.event'), options: eventOptions(ui, input.events, input.now), minValues: 0, required: false },
            t('split.create.eventHint'),
          ),
        ]
      : []),
    ui.textField({ customId: CREATE_FIELDS.note, label: t('split.create.note'), placeholder: t('split.create.noteHint'), maxLength: 200, required: false }),
  ]);
}

export function noIslandsView(ui: Kit): UiMessage {
  return ui.notice('info', {
    title: ui.t('split.create.noIslandsTitle'),
    body: ui.t('split.create.noIslandsBody'),
    actions: [ui.row(ui.openOnSite('/admin/islands'))],
  });
}

export function createInvalidView(ui: Kit): UiMessage {
  return ui.notice('warning', { title: ui.t('split.create.invalidTitle'), body: ui.t('split.create.invalidBody') });
}

export interface CreatedInput {
  id: number;
  fromEvent: boolean;
  /** Discord's member picker to add participants right away. */
  addId: string;
  openId: string;
}

export function createdView(ui: Kit, input: CreatedInput): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'success',
    area: t('split.name', { id: input.id }),
    compact: true,
    title: t('split.create.doneTitle', { id: input.id }),
    body: [t(input.fromEvent ? 'split.create.doneEvent' : 'split.create.doneSolo'), `-# ${t('split.create.doneSite')}`].join('\n'),
    actions: [
      ui.row(ui.userSelect({ customId: input.addId, placeholder: t('split.participants.add'), minValues: 1, maxValues: 25 })),
      ui.row(
        ui.button({ label: t('split.create.open'), customId: input.openId }),
        ui.openOnSite(`/splits/${input.id}`, t('split.site')),
      ),
    ],
  });
}

// ── Roster notices ──────────────────────────────────────────────────────────

/** The footer line after a roster change: who was added or removed, and who could not be. */
export function rosterNotice(
  t: Translator,
  input: { added?: readonly string[]; removed?: readonly string[]; already?: readonly string[]; failed?: readonly string[] },
): string | undefined {
  const parts: string[] = [];
  if (input.added?.length) parts.push(t('split.participants.addedNotice', { users: input.added.join(' ') }));
  if (input.removed?.length) parts.push(t('split.participants.removedNotice', { users: input.removed.join(' ') }));
  if (input.already?.length) parts.push(t('split.participants.alreadyNotice', { users: input.already.join(' ') }));
  if (input.failed?.length) parts.push(t('split.participants.failedNotice', { users: input.failed.join(' ') }));
  return parts.length > 0 ? parts.join(' · ') : undefined;
}
