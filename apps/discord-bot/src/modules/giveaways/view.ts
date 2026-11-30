import type { APIModalInteractionResponseCallbackData } from 'discord.js';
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
    return `• ${ui.plain(prize.openalbion_item_name, 100)} — ${tier}${qualityLabel(t, prize.openalbion_item_quality)} · ×${prize.quantity}`;
  });
  const silver = silverAmount(giveaway);
  if (silver > 0) lines.push(`• ${t('giveaways.card.silver', { amount: ui.silver(silver) })}`);
  const regear = giveaway.regear_request_bonus ?? 0;
  if (regear > 0) lines.push(`• ${t.plural('giveaways.card.regear', regear)}`);
  return lines;
}

function winnerMention(ui: Kit, giveaway: Giveaway): string {
  return giveaway.winner_discord_id
    ? ui.mention.user(giveaway.winner_discord_id)
    : ui.plain(giveaway.winner_username ?? '?', 64);
}

/**
 * The public card: prizes, draw time, participants, and Join / Withdraw / ⋯. Once the giveaway is
 * drawn, cancelled or closed empty the buttons stay, disabled, and the card says how it ended.
 */
export function giveawayCardView(ui: Kit, giveaway: Giveaway, ids: CardIds, pingRoleId: string | null = null): UiMessage {
  const { t } = ui;
  const open = giveaway.status === 'open';
  const ends = giveaway.ends_at;
  const lines = [
    t('giveaways.card.draw', { when: ui.ts(ends, 'F'), relative: ui.ts(ends, 'R') }),
    t.plural('giveaways.card.entries', giveaway.entry_count),
    '',
    t('giveaways.card.prizes'),
    ui.list(prizeLines(ui, giveaway), t('giveaways.card.noPrizes')),
  ];
  if (giveaway.status === 'drawn') lines.push('', `**${t('giveaways.card.winner', { winner: winnerMention(ui, giveaway) })}**`);
  const ended: Record<string, { tone: 'success' | 'denied' | 'warning'; label: string }> = {
    drawn: { tone: 'success', label: t('giveaways.card.drawn') },
    cancelled: { tone: 'denied', label: t('giveaways.card.cancelled') },
    expired_empty: { tone: 'warning', label: t('giveaways.card.empty') },
  };
  const end = open ? undefined : ended[giveaway.status];
  return ui.card({
    tone: end?.tone ?? 'brand',
    area: t('common.modules.giveaways'),
    headerExtra: end ? [end.label] : [],
    ping: pingRoleId ? ui.mention.role(pingRoleId) : undefined,
    mentions: pingRoleId ? { roles: [pingRoleId] } : {},
    title: `🎁 ${ui.plain(giveaway.title, 120)}`,
    body: giveaway.description?.trim() ? ui.truncate(giveaway.description.trim(), 1500) : undefined,
    blocks: [ui.separator(), ui.text(lines.join('\n'))],
    actions: [
      ui.row(
        ui.button({ label: t('giveaways.card.join'), customId: ids.join, tone: 'success', emoji: '🎉', disabled: !open }),
        ui.button({ label: t('giveaways.card.leave'), customId: ids.leave, disabled: !open }),
        ui.button({ label: '⋯', customId: ids.menu, disabled: !open }),
      ),
    ],
    footer: t('giveaways.card.footer', { host: ui.plain(giveaway.created_by_username, 64), id: giveaway.id }),
  });
}

/** Posted under the card once the winner is drawn: the one message that pings them. */
export function giveawayWinnerView(ui: Kit, giveaway: Giveaway): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'success',
    area: t('common.modules.giveaways'),
    title: t('giveaways.winner.title', { winner: winnerMention(ui, giveaway) }),
    body: t('giveaways.winner.body', {
      title: ui.plain(giveaway.title, 120),
      entries: t.plural('giveaways.winner.entries', giveaway.entry_count),
      host: ui.plain(giveaway.created_by_username, 64),
    }),
    mentions: giveaway.winner_discord_id ? { users: [giveaway.winner_discord_id] } : {},
  });
}

export function joinedView(ui: Kit, giveaway: Giveaway, entered: boolean): UiMessage {
  const title = ui.plain(giveaway.title, 120);
  return entered
    ? ui.notice('success', { title: ui.t('giveaways.joined.title'), body: ui.t('giveaways.joined.body', { title }) })
    : ui.notice('info', { title: ui.t('giveaways.left.title'), body: ui.t('giveaways.left.body', { title }) });
}

/** The private "⋯" menu for `giveaways.manage`: Draw now, Cancel. */
export function managerMenuView(ui: Kit, giveaway: Giveaway, ids: { draw: string; cancel: string }): UiMessage {
  const { t } = ui;
  const open = giveaway.status === 'open';
  return ui.card({
    tone: 'info',
    title: t('giveaways.menu.title', { title: ui.plain(giveaway.title, 120) }),
    body: t('giveaways.menu.body'),
    actions: [
      ui.row(
        ui.button({ label: t('giveaways.menu.draw'), customId: ids.draw, tone: 'primary', disabled: !open }),
        ui.button({ label: t('giveaways.menu.cancel'), customId: ids.cancel, tone: 'danger', disabled: !open }),
      ),
      ui.row(ui.openOnSite(`/admin/giveaways/${giveaway.id}`)),
    ],
  });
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
    return ui.notice('success', { title: t('giveaways.drawn.title'), body: t('giveaways.drawn.body', { winner: winnerMention(ui, giveaway), title }) });
  }
  if (giveaway.status === 'expired_empty') {
    return ui.notice('info', { title: t('giveaways.drawnEmpty.title'), body: t('giveaways.drawnEmpty.body', { title }) });
  }
  return ui.notice('success', { title: t('giveaways.cancelled.title'), body: t('giveaways.cancelled.body', { title }) });
}

export function listView(
  ui: Kit,
  input: { items: readonly Giveaway[]; total: number; guildId: string },
): UiMessage {
  const { t } = ui;
  if (input.items.length === 0) {
    return ui.notice('info', { title: t('giveaways.list.emptyTitle'), body: t('giveaways.list.emptyBody') });
  }
  const lines = input.items.map((giveaway) => {
    const line = `• ${t('giveaways.list.line', {
      title: ui.plain(giveaway.title, 80),
      when: ui.ts(giveaway.ends_at, 'R'),
      entries: t.plural('giveaways.card.entries', giveaway.entry_count),
    })}`;
    const url =
      giveaway.discord_channel_id && giveaway.discord_message_id
        ? `https://discord.com/channels/${input.guildId}/${giveaway.discord_channel_id}/${giveaway.discord_message_id}`
        : null;
    return url ? `${line} · [${t('giveaways.list.card')}](${url})` : line;
  });
  const more = input.total - input.items.length;
  return ui.card({
    tone: 'brand',
    area: t('common.modules.giveaways'),
    title: t.plural('giveaways.list.title', input.total),
    body: lines.join('\n'),
    footer: more > 0 ? t('giveaways.list.more', { count: more }) : undefined,
    actions: [ui.row(ui.openOnSite('/admin/giveaways'))],
  });
}

export const FORM_FIELDS = {
  prize: 'title',
  when: 'ends_at',
  silver: 'silver',
  regear: 'regear',
  description: 'description',
} as const;

export function createFormView(ui: Kit, customId: string, zone: string): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(customId, t('giveaways.form.title'), [
    ui.textField({ customId: FORM_FIELDS.prize, label: t('giveaways.form.prize'), description: t('giveaways.form.prizeHint'), maxLength: 120 }),
    ui.textField({ customId: FORM_FIELDS.when, label: t('giveaways.form.when'), description: t('giveaways.form.whenHint', { zone }), maxLength: 40 }),
    ui.textField({ customId: FORM_FIELDS.silver, label: t('giveaways.form.silver'), description: t('giveaways.form.silverHint'), required: false, maxLength: 15 }),
    ui.textField({ customId: FORM_FIELDS.regear, label: t('giveaways.form.regear'), description: t('giveaways.form.regearHint'), required: false, maxLength: 4 }),
    ui.textField({ customId: FORM_FIELDS.description, label: t('giveaways.form.description'), required: false, paragraph: true, maxLength: 2000 }),
  ]);
}

export function createdView(ui: Kit, giveaway: Giveaway, channelId: string | null): UiMessage {
  const { t } = ui;
  const vars = { title: ui.plain(giveaway.title, 120), when: ui.ts(giveaway.ends_at, 'F') };
  const body = channelId
    ? t('giveaways.created.body', { ...vars, channel: ui.mention.channel(channelId) })
    : t('giveaways.created.noChannel', vars);
  return ui.notice('success', {
    title: t('giveaways.created.title'),
    body: `${body}\n-# ${t('giveaways.created.items')}`,
    actions: [ui.row(ui.openOnSite(`/admin/giveaways/${giveaway.id}`))],
  });
}

export type InvalidReason = 'when' | 'past' | 'zone' | 'prize' | 'number';

export function invalidView(ui: Kit, reason: InvalidReason, value = ''): UiMessage {
  const { t } = ui;
  const shown = ui.plain(value, 40);
  switch (reason) {
    case 'when':
      return ui.notice('warning', { title: t('giveaways.invalid.whenTitle'), body: t('giveaways.invalid.whenBody', { value: shown }) });
    case 'past':
      return ui.notice('warning', { title: t('giveaways.invalid.pastTitle'), body: t('giveaways.invalid.pastBody') });
    case 'zone':
      return ui.notice('error', { title: t('giveaways.invalid.zoneTitle'), body: t('giveaways.invalid.zoneBody') });
    case 'prize':
      return ui.notice('warning', { title: t('giveaways.invalid.prizeTitle'), body: t('giveaways.invalid.prizeBody') });
    case 'number':
      return ui.notice('warning', { title: t('giveaways.invalid.numberTitle', { value: shown }), body: t('giveaways.invalid.numberBody') });
  }
}
