import type { APIComponentInContainer, APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import type { Giveaway } from './api.js';

/** Custom ids of the card's buttons, from the module's codecs. */
export interface CardIds {
  join: string;
  leave: string;
  menu: string;
}

const QUALITY = ['normal', 'good', 'outstanding', 'excellent', 'masterpiece'] as const;

function qualityLabel(t: Translator, quality: number): string {
  const key = QUALITY[quality - 1];
  return key ? t(`giveaways.quality.${key}`) : `Q${quality}`;
}

function silverAmount(giveaway: Giveaway): number {
  const amount = Number(giveaway.silver_amount ?? 0);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

function prizeLines(ui: Kit, giveaway: Giveaway): string[] {
  const { t } = ui;
  const lines = giveaway.prizes.map((prize) => {
    const tier = prize.openalbion_item_tier ? `${prize.openalbion_item_tier} · ` : '';
    return `🎒 ${ui.plain(prize.openalbion_item_name, 100)} — ${tier}${qualityLabel(t, prize.openalbion_item_quality)} ×${prize.quantity}`;
  });
  const silver = silverAmount(giveaway);
  if (silver > 0) lines.push(t('giveaways.card.silver', { amount: ui.silver(silver) }));
  const regear = giveaway.regear_request_bonus ?? 0;
  if (regear > 0) lines.push(t.plural('giveaways.card.regear', regear));
  return lines;
}

function prizesBlock(ui: Kit, giveaway: Giveaway): APIComponentInContainer {
  const { t } = ui;
  return ui.text([t('giveaways.card.prizes'), ui.list(prizeLines(ui, giveaway), t('giveaways.card.noPrizes'))].join('\n'));
}

function winnerMention(ui: Kit, giveaway: Giveaway): string {
  return giveaway.winner_discord_id
    ? ui.mention.user(giveaway.winner_discord_id)
    : ui.plain(giveaway.winner_username ?? '?', 64);
}

/** The description as small grey lines. */
function descriptionLines(ui: Kit, giveaway: Giveaway): string[] {
  const description = giveaway.description?.trim();
  if (!description) return [];
  return ui
    .truncate(description, 1500)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `-# ${line}`);
}

/**
 * The public card. Open: draw time, participants, prizes and Join / Withdraw / ⋯. Once drawn,
 * cancelled or closed empty it says how it ended and drops the buttons.
 */
export function giveawayCardView(ui: Kit, giveaway: Giveaway, ids: CardIds, pingRoleId: string | null = null): UiMessage {
  const { t } = ui;
  const title = `🎁 ${ui.plain(giveaway.title, 120)}`;
  const footer = t('giveaways.card.footer', { host: ui.plain(giveaway.created_by_username, 64), id: giveaway.id });
  const area = t('common.modules.giveaways');
  const entries = t.plural('giveaways.card.entries', giveaway.entry_count);

  switch (giveaway.status) {
    case 'drawn':
      return ui.card({
        tone: 'success',
        area,
        headerExtra: [t('giveaways.card.drawn')],
        titleLevel: 2,
        title,
        body: [t('giveaways.card.winner', { winner: winnerMention(ui, giveaway) }), t.plural('giveaways.card.drawnAmong', giveaway.entry_count)].join('\n'),
        blocks: [ui.separator(), prizesBlock(ui, giveaway)],
        footer,
      });
    case 'cancelled':
      return ui.card({
        tone: 'denied',
        area,
        headerExtra: [t('giveaways.card.cancelled')],
        titleLevel: 2,
        title,
        body: [t('giveaways.card.cancelledTitle'), `👥 ${entries}`].join('\n'),
        footer,
      });
    case 'expired_empty':
      return ui.card({
        tone: 'warning',
        area,
        headerExtra: [t('giveaways.card.empty')],
        titleLevel: 2,
        title,
        body: t('giveaways.card.emptyTitle'),
        footer,
      });
  }

  const ends = giveaway.ends_at;
  return ui.card({
    tone: 'brand',
    area,
    ping: pingRoleId ? ui.mention.role(pingRoleId) : undefined,
    mentions: pingRoleId ? { roles: [pingRoleId] } : {},
    titleLevel: 2,
    title,
    body: [
      t('giveaways.card.draw', { when: ui.ts(ends, 'F') }),
      t('giveaways.card.status', { relative: ui.ts(ends, 'R'), entries }),
      ...descriptionLines(ui, giveaway),
    ].join('\n'),
    blocks: [ui.separator(), prizesBlock(ui, giveaway), ui.separator()],
    actions: [
      ui.row(
        ui.button({ label: t('giveaways.card.join'), customId: ids.join, tone: 'success' }),
        ui.button({ label: t('giveaways.card.leave'), customId: ids.leave, tone: 'danger' }),
        ui.button({ label: '⋯', customId: ids.menu }),
      ),
    ],
    footer,
  });
}

/** Posted under the card once the winner is drawn: the one message that pings them. */
export function giveawayWinnerView(ui: Kit, giveaway: Giveaway): UiMessage {
  const { t } = ui;
  const winner = winnerMention(ui, giveaway);
  return ui.card({
    tone: 'success',
    area: t('common.modules.giveaways'),
    ping: giveaway.winner_discord_id ? winner : undefined,
    titleLevel: 2,
    title: t('giveaways.winner.title', { winner }),
    body: [
      t('giveaways.winner.prize', { title: ui.plain(giveaway.title, 120) }),
      t.plural('giveaways.winner.entries', giveaway.entry_count),
    ].join('\n'),
    footer: t('giveaways.winner.pickup', { host: ui.plain(giveaway.created_by_username, 64) }),
    mentions: giveaway.winner_discord_id ? { users: [giveaway.winner_discord_id] } : {},
  });
}

/** A private reply about a giveaway: compact header, emoji title, a line or two. */
function reply(ui: Kit, tone: 'success' | 'info' | 'warning' | 'error' | 'brand', title: string, body?: string, actions: Parameters<Kit['card']>[0]['actions'] = []): UiMessage {
  return ui.card({ tone, area: ui.t('common.modules.giveaways'), compact: true, title, body, actions });
}

export function joinedView(ui: Kit, giveaway: Giveaway, entered: boolean): UiMessage {
  const title = ui.plain(giveaway.title, 120);
  return entered
    ? reply(ui, 'success', ui.t('giveaways.joined.title'), ui.t('giveaways.joined.body', { title }))
    : reply(ui, 'info', ui.t('giveaways.left.title'), ui.t('giveaways.left.body', { title }));
}

/** The private "⋯" menu for `giveaways.manage`: Draw now, Cancel, the website. */
export function managerMenuView(ui: Kit, giveaway: Giveaway, ids: { draw: string; cancel: string }): UiMessage {
  const { t } = ui;
  const open = giveaway.status === 'open';
  return reply(ui, 'brand', t('giveaways.menu.title', { title: ui.plain(giveaway.title, 120) }), `-# ${t('giveaways.menu.body')}`, [
    ui.row(
      ui.button({ label: t('giveaways.menu.draw'), customId: ids.draw, tone: 'success', disabled: !open }),
      ui.button({ label: t('giveaways.menu.cancel'), customId: ids.cancel, tone: 'danger', disabled: !open }),
      ui.openOnSite(`/admin/giveaways/${giveaway.id}`, t('giveaways.menu.site')),
    ),
  ]);
}

export function drawConfirmCopy(t: Translator, title: string): { title: string; body: string; confirmLabel: string } {
  return { title: t('giveaways.drawConfirm.title', { title }), body: t('giveaways.drawConfirm.body'), confirmLabel: t('giveaways.drawConfirm.button') };
}

export function cancelConfirmCopy(t: Translator, title: string): { title: string; body: string; confirmLabel: string } {
  return { title: t('giveaways.cancelConfirm.title', { title }), body: t('giveaways.cancelConfirm.body'), confirmLabel: t('giveaways.cancelConfirm.button') };
}

/** The officer's answer after Draw or Cancel. */
export function closedView(ui: Kit, giveaway: Giveaway): UiMessage {
  const { t } = ui;
  const title = ui.plain(giveaway.title, 120);
  if (giveaway.status === 'drawn') {
    return reply(ui, 'success', t('giveaways.drawn.title', { winner: winnerMention(ui, giveaway) }), t('giveaways.drawn.body', { title }));
  }
  if (giveaway.status === 'expired_empty') {
    return reply(ui, 'info', t('giveaways.drawnEmpty.title'), t('giveaways.drawnEmpty.body', { title }));
  }
  return reply(ui, 'success', t('giveaways.cancelled.title'), t('giveaways.cancelled.body', { title }));
}

export interface ListInput {
  items: readonly Giveaway[];
  total: number;
  page: number;
  pages: number;
  guildId: string;
  /** `giveaways.create`: the New button. */
  canCreate: boolean;
  /** `giveaways.manage`: the select that opens a giveaway's menu. */
  canManage: boolean;
  ids: { page: (page: number) => string; create: string; pick: string };
}

/**
 * The `/giveaway` panel: the open giveaways, a page at a time, each with a link to its card;
 * New for whoever may create; a select to manage one for whoever may draw and cancel.
 */
export function listView(ui: Kit, input: ListInput): UiMessage {
  const { t } = ui;
  if (input.items.length === 0) {
    return reply(
      ui,
      'info',
      t('giveaways.list.emptyTitle'),
      t('giveaways.list.emptyBody'),
      input.canCreate ? [ui.row(ui.button({ label: t('giveaways.list.newLong'), customId: input.ids.create, tone: 'primary' }))] : [],
    );
  }
  const sections = input.items.map((giveaway) => {
    const lines = `**${ui.plain(giveaway.title, 80)}**\n${t('giveaways.list.line', { when: ui.ts(giveaway.ends_at, 'R'), entries: String(giveaway.entry_count) })}`;
    const link =
      giveaway.discord_channel_id && giveaway.discord_message_id
        ? ui.linkButton(t('giveaways.list.card'), `https://discord.com/channels/${input.guildId}/${giveaway.discord_channel_id}/${giveaway.discord_message_id}`)
        : ui.openOnSite(`/admin/giveaways/${giveaway.id}`, t('giveaways.list.site'));
    return ui.section(lines, link);
  });
  const actions = [];
  if (input.canManage) {
    actions.push(
      ui.selectRow({
        customId: input.ids.pick,
        placeholder: t('giveaways.list.pick'),
        options: input.items.map((giveaway) => ({
          label: ui.plain(giveaway.title, 90),
          value: String(giveaway.id),
          description: `#${giveaway.id} · 👥 ${giveaway.entry_count}`,
          emoji: '🎁',
        })),
      }),
    );
  }
  const create = input.canCreate ? ui.button({ label: t('giveaways.list.new'), customId: input.ids.create, tone: 'primary' }) : null;
  if (input.pages > 1) {
    const pager = ui.paginator({ page: input.page, pages: input.pages, customId: input.ids.page });
    actions.push(create ? { ...pager, components: [...pager.components, create] } : pager);
  } else if (create) {
    actions.push(ui.row(create));
  }
  return ui.card({
    tone: 'brand',
    area: t('common.modules.giveaways'),
    titleLevel: 2,
    title: t.plural('giveaways.list.title', input.total),
    blocks: [ui.separator(), ...sections, ui.separator()],
    actions,
  });
}

export const FORM_FIELDS = {
  prize: 'title',
  when: 'ends_at',
  silver: 'silver',
  regear: 'regear',
  description: 'description',
} as const;

export type FormValues = Partial<Record<(typeof FORM_FIELDS)[keyof typeof FORM_FIELDS], string>>;

/** The creation form; `values` fills it again after a mistake. */
export function createFormView(ui: Kit, customId: string, zone: string, values: FormValues = {}): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  const value = (key: keyof FormValues) => (values[key] ? { value: values[key] } : {});
  return ui.modal(customId, t('giveaways.form.title'), [
    ui.textField({ customId: FORM_FIELDS.prize, label: t('giveaways.form.prize'), description: t('giveaways.form.prizeHint'), maxLength: 120, ...value(FORM_FIELDS.prize) }),
    ui.textField({ customId: FORM_FIELDS.when, label: t('giveaways.form.when'), description: t('giveaways.form.whenHint', { zone }), maxLength: 40, ...value(FORM_FIELDS.when) }),
    ui.textField({ customId: FORM_FIELDS.silver, label: t('giveaways.form.silver'), description: t('giveaways.form.silverHint'), required: false, maxLength: 15, ...value(FORM_FIELDS.silver) }),
    ui.textField({ customId: FORM_FIELDS.regear, label: t('giveaways.form.regear'), description: t('giveaways.form.regearHint'), required: false, maxLength: 4, ...value(FORM_FIELDS.regear) }),
    ui.textField({ customId: FORM_FIELDS.description, label: t('giveaways.form.description'), required: false, paragraph: true, maxLength: 2000, ...value(FORM_FIELDS.description) }),
  ]);
}

export function createdView(ui: Kit, giveaway: Giveaway, channelId: string | null): UiMessage {
  const { t } = ui;
  const where = channelId ? t('giveaways.created.channel', { channel: ui.mention.channel(channelId) }) : t('giveaways.created.noChannel');
  return reply(
    ui,
    'success',
    t('giveaways.created.title'),
    [t('giveaways.created.body', { title: ui.plain(giveaway.title, 120), when: ui.ts(giveaway.ends_at, 'F') }), `-# ${where}`].join('\n'),
    [ui.row(ui.openOnSite(`/admin/giveaways/${giveaway.id}`, t('giveaways.created.items')))],
  );
}

export type InvalidReason = 'when' | 'past' | 'zone' | 'prize' | 'number';

/** A form the bot could not accept; "Fix" opens it again, filled in, when `fixId` is given. */
export function invalidView(ui: Kit, reason: InvalidReason, value = '', fixId: string | null = null): UiMessage {
  const { t } = ui;
  const shown = ui.plain(value, 40);
  const fix = fixId ? [ui.row(ui.button({ label: t('giveaways.invalid.fix'), customId: fixId, tone: 'primary' }))] : [];
  switch (reason) {
    case 'when':
      return reply(ui, 'warning', t('giveaways.invalid.whenTitle', { value: shown }), t('giveaways.invalid.examples'), fix);
    case 'past':
      return reply(ui, 'warning', t('giveaways.invalid.pastTitle'), t('giveaways.invalid.pastBody'), fix);
    case 'zone':
      return reply(ui, 'error', t('giveaways.invalid.zoneTitle'), t('giveaways.invalid.zoneBody'));
    case 'prize':
      return reply(ui, 'warning', t('giveaways.invalid.prizeTitle'), t('giveaways.invalid.prizeBody'), fix);
    case 'number':
      return reply(ui, 'warning', t('giveaways.invalid.numberTitle', { value: shown }), t('giveaways.invalid.numberBody'), fix);
  }
}
