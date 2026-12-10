import type { APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import type { ClosingStatus, SplitDetail, SplitIsland, SplitSummary } from './api.js';
import { buffNote, moneyLines, participantLabel, splitContext, statusLabel, statusTone } from './forum.js';
import { decimal, netValue } from './money.js';

/** Field ids of the creation form. */
export const CREATE_FIELDS = { tab: 'tab', value: 'value', repairs: 'repairs', event: 'event', note: 'note' } as const;

/** Participants listed on the private participants card; the rest are on the website. */
const MAX_PARTICIPANT_LINES = 20;

function splitTitle(t: Translator, split: Pick<SplitSummary, 'id' | 'event_title'>): string {
  return `${t('split.name', { id: split.id })} · ${splitContext(t, split)}`;
}

// ── List ────────────────────────────────────────────────────────────────────

export interface ListInput {
  items: readonly SplitSummary[];
  total: number;
  page: number;
  pages: number;
  pageId: (page: number) => string;
  openId: string;
}

/** `/split list`: one page of splits, a select to open one, and the pages. */
export function listView(ui: Kit, input: ListInput): UiMessage {
  const { t } = ui;
  if (input.items.length === 0 && input.page <= 1) {
    return ui.notice('info', { title: t('split.list.emptyTitle'), body: t('split.list.emptyBody'), icon: false });
  }
  const lines = input.items.map((split) =>
    t('split.list.line', {
      id: split.id,
      context: ui.plain(splitContext(t, split), 60),
      status: statusLabel(t, split.status),
      total: ui.silver(netValue(split)),
      participants: t.plural('split.money.participants', split.participant_count),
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
          label: splitTitle(t, split),
          value: String(split.id),
          description: statusLabel(t, split.status),
        })),
      }),
    );
  }
  if (input.pages > 1) actions.push(ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId }));
  actions.push(ui.row(ui.openOnSite('/splits')));
  return ui.card({
    tone: 'brand',
    area: t('split.command.description'),
    title: t('split.list.title', { count: input.total }),
    body: lines.join('\n'),
    actions,
  });
}

// ── Detail ──────────────────────────────────────────────────────────────────

export interface DetailInput {
  split: SplitDetail;
  /** Custom ids of the status buttons the member may use; none when they may not change it. */
  statusIds: Partial<Record<ClosingStatus, string>>;
  participantsId: string;
}

/** `/split view` and the list's select: the split, its money and what the member can do with it. */
export function detailView(ui: Kit, input: DetailInput): UiMessage {
  const { t } = ui;
  const { split } = input;
  const lines = [
    t('split.view.created', {
      status: statusLabel(t, split.status),
      user: ui.plain(split.created_by_username, 40),
      date: ui.ts(split.created_at, 'd'),
    }),
    ...moneyLines(ui, split),
  ];
  const buttons = [];
  if (input.statusIds.completed) {
    buttons.push(ui.button({ label: t('split.view.complete'), customId: input.statusIds.completed, tone: 'success' }));
  }
  if (input.statusIds.lost) {
    buttons.push(ui.button({ label: t('split.view.lost'), customId: input.statusIds.lost, tone: 'danger' }));
  }
  if (input.statusIds.not_completed) {
    buttons.push(ui.button({ label: t('split.view.notCompleted'), customId: input.statusIds.not_completed }));
  }
  buttons.push(ui.button({ label: t('split.view.participants'), customId: input.participantsId }));
  return ui.card({
    tone: statusTone(split.status),
    title: ui.plain(splitTitle(t, split), 120),
    body: lines.join('\n'),
    actions: [ui.row(...buttons), ui.row(ui.openOnSite(`/splits/${split.id}`))],
    footer: t('split.view.siteHint'),
  });
}

/** "Participants" on the detail: who takes part, with weight, share and buffs. */
export function participantsView(ui: Kit, split: SplitDetail, canEdit: boolean): UiMessage {
  const { t } = ui;
  const shown = split.participants.slice(0, MAX_PARTICIPANT_LINES);
  const lines = shown.map((p) => {
    const line = t('split.participants.line', { user: participantLabel(ui, p), weight: ui.num(decimal(p.weight)) });
    const withShare =
      p.share_amount !== null && p.share_amount !== undefined
        ? t('split.participants.share', { line, share: ui.silver(decimal(p.share_amount)) })
        : line;
    const buffs = buffNote(ui, p);
    return buffs ? `${withShare} · ${buffs}` : withShare;
  });
  const hidden = split.participants.length - shown.length;
  if (hidden > 0) lines.push(`-# ${t('split.participants.more', { count: hidden })}`);
  return ui.card({
    tone: 'brand',
    title: t('split.participants.title', { name: ui.plain(splitTitle(t, split), 100) }),
    body: lines.length > 0 ? lines.join('\n') : t('split.forum.none'),
    actions: [ui.row(ui.openOnSite(`/splits/${split.id}`))],
    footer: canEdit ? t('split.participants.hint') : undefined,
  });
}

// ── Changes ─────────────────────────────────────────────────────────────────

export function statusConfirmCopy(t: Translator, id: number, status: ClosingStatus): { title: string; body: string; confirmLabel: string } {
  return {
    title: t(`split.statusChange.confirmTitle.${status}`, { id }),
    body: t(`split.statusChange.confirmBody.${status}`),
    confirmLabel: t(`split.statusChange.confirmButton.${status}`),
  };
}

export function statusDoneView(ui: Kit, split: Pick<SplitDetail, 'id' | 'status'>): UiMessage {
  return ui.notice('success', {
    title: ui.t('split.statusChange.doneTitle', { id: split.id, status: statusLabel(ui.t, split.status) }),
    body: ui.t('split.statusChange.doneBody'),
    actions: [ui.row(ui.openOnSite(`/splits/${split.id}`))],
  });
}

export function closedView(ui: Kit, split: Pick<SplitDetail, 'id' | 'status'>): UiMessage {
  return ui.notice('info', {
    title: ui.t('split.statusChange.closedTitle', { id: split.id }),
    body: ui.t('split.statusChange.closedBody', { status: statusLabel(ui.t, split.status) }),
    icon: false,
  });
}

export function participantDoneView(
  ui: Kit,
  input: { action: 'add' | 'remove'; discordId: string; split: Pick<SplitDetail, 'id' | 'participants'> },
): UiMessage {
  const { t } = ui;
  return ui.notice('success', {
    title: t(input.action === 'add' ? 'split.participants.addedTitle' : 'split.participants.removedTitle', {
      user: ui.mention.user(input.discordId),
      id: input.split.id,
    }),
    body: t('split.participants.doneBody', { participants: t.plural('split.money.participants', input.split.participants.length) }),
  });
}

export function notMemberView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('split.participants.notMember', { user: ui.mention.user(discordId) }),
    body: ui.t('split.participants.notMemberBody'),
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

/** The minimal creation form: where the loot is, its value, repairs, an event and a note. */
export function createFormView(ui: Kit, input: { customId: string; islands: readonly SplitIsland[] }): APIModalInteractionResponseCallbackData {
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
    ui.textField({ customId: CREATE_FIELDS.event, label: t('split.create.event'), placeholder: t('split.create.eventHint'), maxLength: 12, required: false }),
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

export function createdView(ui: Kit, input: { id: number; fromEvent: boolean }): UiMessage {
  const { t } = ui;
  return ui.notice('success', {
    title: t('split.create.doneTitle', { id: input.id }),
    body: [t(input.fromEvent ? 'split.create.doneEvent' : 'split.create.doneSolo'), t('split.create.doneSite')].join('\n'),
    actions: [ui.row(ui.openOnSite(`/splits/${input.id}`))],
  });
}
