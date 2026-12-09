import type { Translator } from '../../copy/index.js';
import type { Kit, Tone, UiMessage } from '../../ui/index.js';
import { decimal, equalShare, netValue, type DecimalLike, type SplitMoney } from './money.js';

/**
 * The split's Forum post, kept current by the poller (`services/split-forum.ts`). A public message:
 * drawn with the kit in the server's language. Pure, so it snapshots.
 */

const DISCORD_ID = /^\d{17,20}$/;

/** Room for the participant line; the rest of the post stays well under Discord's 4000. */
export const PARTICIPANTS_MAX_CHARS = 1500;

/** A split-weight buff on a participant: a percent added to their weight, negative for debuffs. */
export interface ParticipantBuff {
  name: string;
  percent: DecimalLike;
}

export interface ForumParticipant {
  username: string;
  discord_id?: string | null;
  weight: DecimalLike;
  /** `weight × (1 + Σbuffs)`; absent on payloads older than buffs. */
  effective_weight?: DecimalLike;
  share_amount?: DecimalLike;
  buffs?: readonly ParticipantBuff[] | null;
  /** Share minus the share with no buffs on anyone; `null` without buffs or before the net is known. */
  buff_delta?: DecimalLike;
}

/** What the post shows: the backend's `SplitDetail`, as the sync endpoint returns it. */
export interface ForumSplit extends SplitMoney {
  id: number;
  status: string;
  event_title?: string | null;
  note?: string | null;
  island_name?: string | null;
  island_city?: string | null;
  /** `city` or `hideout`; a hideout has no city. */
  island_kind?: string | null;
  island_tab_name?: string | null;
  created_at: string;
  participants: readonly ForumParticipant[];
}

export function statusTone(status: string): Tone {
  switch (status) {
    case 'completed':
      return 'success';
    case 'lost':
    case 'not_completed':
      return 'denied';
    default:
      return 'brand';
  }
}

export function statusLabel(t: Translator, status: string): string {
  switch (status) {
    case 'pending':
    case 'awaiting_event':
    case 'completed':
    case 'not_completed':
    case 'lost':
      return t(`split.status.${status}`);
    default:
      return status;
  }
}

/** The event the split belongs to, or "No event". */
export function splitContext(t: Translator, split: Pick<ForumSplit, 'event_title'>): string {
  return split.event_title?.trim() || t('split.noEvent');
}

const MONTH_DAY: Record<string, Intl.DateTimeFormat> = {};

/** `3 dic` / `Dec 3`: thread names cannot hold Discord timestamps. Albion runs on UTC. */
function shortDate(locale: string, iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  MONTH_DAY[locale] ??= new Intl.DateTimeFormat(locale === 'it' ? 'it-IT' : 'en-US', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return MONTH_DAY[locale].format(date).replace('.', '');
}

/** `Split #118 · ZvZ Wednesday · Dec 3`, at most 100 characters. */
export function splitThreadName(ui: Pick<Kit, 't' | 'locale'>, split: Pick<ForumSplit, 'id' | 'event_title' | 'created_at'>): string {
  const parts = [ui.t('split.name', { id: split.id }), splitContext(ui.t, split), shortDate(ui.locale, split.created_at)].filter(Boolean);
  return Array.from(parts.join(' · ')).slice(0, 100).join('');
}

/** How a participant is named: a mention when we know their Discord id, else their name in bold. */
export function participantLabel(ui: Pick<Kit, 'plain' | 'mention'>, participant: ForumParticipant): string {
  return participant.discord_id && DISCORD_ID.test(participant.discord_id)
    ? ui.mention.user(participant.discord_id)
    : `**${ui.plain(participant.username, 40)}**`;
}

/**
 * Names on one line, cut at a whole name: what does not fit becomes "and N more". Never cuts a
 * name in half. Returns the line and how many names it shows.
 */
export function namesLine(t: Translator, labels: readonly string[], maxChars = PARTICIPANTS_MAX_CHARS): { line: string; shown: number } {
  const all = labels.join(' ');
  if (all.length <= maxChars) return { line: all, shown: labels.length };
  let shown = 0;
  let line = '';
  for (let i = 0; i < labels.length; i++) {
    const candidate = line ? `${line} ${labels[i]}` : labels[i];
    const tail = ` ${t('split.forum.more', { count: labels.length - (i + 1) })}`;
    if (candidate.length + tail.length > maxChars) break;
    line = candidate;
    shown = i + 1;
  }
  return { line: `${line} ${t('split.forum.more', { count: labels.length - shown })}`.trim(), shown };
}

/** Buffs named per participant; the rest read as "+2 more". */
const MAX_BUFFS_PER_PARTICIPANT = 3;
/** Buffed participants listed on the forum post; the rest are on the website. */
const MAX_FORUM_BUFF_LINES = 10;

/** `+3` / `−5`, with the typographic minus the other money lines use. */
function signed(value: number, format: (abs: number) => string): string {
  return `${value < 0 ? '−' : '+'}${format(Math.abs(value))}`;
}

/**
 * A participant's buffs and what they change, compact: `Caller's Cut +3% · +14,229 from buffs`.
 * The silver delta shows when it is not zero (it is negative for those funding others' buffs).
 * Empty without buffs and delta.
 */
export function buffNote(ui: Pick<Kit, 't' | 'num' | 'silver' | 'plain'>, participant: ForumParticipant): string {
  const { t } = ui;
  const parts: string[] = [];
  const buffs = (participant.buffs ?? []).filter((buff) => decimal(buff.percent) !== 0);
  if (buffs.length > 0) {
    const named = buffs
      .slice(0, MAX_BUFFS_PER_PARTICIPANT)
      .map((buff) => t('split.buffs.item', { name: ui.plain(buff.name, 30), percent: signed(decimal(buff.percent), (v) => ui.num(v)) }));
    if (buffs.length > MAX_BUFFS_PER_PARTICIPANT) named.push(t('split.buffs.more', { count: buffs.length - MAX_BUFFS_PER_PARTICIPANT }));
    parts.push(named.join(', '));
  }
  const delta = decimal(participant.buff_delta);
  if (Math.round(delta) !== 0) parts.push(t('split.buffs.delta', { amount: signed(delta, (v) => ui.silver(v)) }));
  return parts.join(' · ');
}

/** The forum post's buff lines: only the participants with a buff, at most ten. */
function buffLines(ui: Kit, participants: readonly ForumParticipant[]): string[] {
  const buffed = participants.filter((p) => (p.buffs ?? []).some((buff) => decimal(buff.percent) !== 0));
  const lines = buffed.slice(0, MAX_FORUM_BUFF_LINES).map((p) => `${participantLabel(ui, p)} · ${buffNote(ui, p)}`);
  const hidden = buffed.length - MAX_FORUM_BUFF_LINES;
  if (hidden > 0) lines.push(`-# ${ui.t('split.forum.more', { count: hidden })}`);
  return lines;
}

/** The money line: total, guild fee and market tax, then each participant's share or the pool. */
export function moneyLines(ui: Kit, split: ForumSplit): string[] {
  const { t } = ui;
  const net = netValue(split);
  const share = equalShare(split.participants, net);
  const count = t.plural('split.money.participants', split.participants.length);
  return [
    t('split.money.total', {
      total: ui.silver(decimal(split.estimated_market_value)),
      fee: ui.num(decimal(split.fee)),
      tax: ui.num(decimal(split.market_tax)),
    }),
    `${share !== null ? t('split.money.each', { share: ui.silver(share) }) : t('split.money.net', { net: ui.silver(net) })} · ${count}`,
  ];
}

/** `fort_sterling` → `Fort Sterling`: the backend sends the city key, the post shows the game's name. */
export function cityName(key: string): string {
  return key
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

export function splitForumPost(ui: Kit, split: ForumSplit): UiMessage {
  const { t } = ui;
  const lines = moneyLines(ui, split);
  if (split.island_name || split.island_tab_name) {
    const place =
      split.island_kind === 'hideout'
        ? t('split.forum.hideout')
        : ui.plain(split.island_city ? cityName(split.island_city) : '—', 30);
    lines.push(
      t('split.forum.location', {
        island: ui.plain(split.island_name ?? '—', 60),
        tab: ui.plain(split.island_tab_name ?? '—', 60),
        city: place,
      }),
    );
  } else if (split.status === 'pending' || split.status === 'awaiting_event') {
    // The tab is optional at creation but required to complete the split.
    lines.push(`-# ${t('split.forum.noTab')}`);
  }
  if (split.note?.trim()) lines.push(`-# ${t('split.forum.note', { note: ui.plain(split.note, 200) })}`);

  const shownIds: string[] = [];
  let roster = t('split.forum.none');
  if (split.participants.length > 0) {
    const labels = split.participants.map((p) => participantLabel(ui, p));
    const { line, shown } = namesLine(t, labels);
    roster = line;
    for (const p of split.participants.slice(0, shown)) {
      if (p.discord_id && DISCORD_ID.test(p.discord_id)) shownIds.push(p.discord_id);
    }
  }

  const blocks = [ui.text(`${t('split.forum.participants')}\n${roster}`)];
  const buffs = buffLines(ui, split.participants);
  if (buffs.length > 0) blocks.push(ui.text(`${t('split.buffs.title')}\n${buffs.join('\n')}`));

  return ui.card({
    tone: statusTone(split.status),
    area: t('split.name', { id: split.id }),
    headerExtra: [statusLabel(t, split.status)],
    title: ui.plain(splitContext(t, split), 120),
    body: lines.join('\n'),
    blocks,
    actions: [ui.row(ui.openOnSite(`/splits/${split.id}`))],
    // The post pings who took part when it is created, as the old one did; edits never ping.
    mentions: { users: shownIds },
  });
}
