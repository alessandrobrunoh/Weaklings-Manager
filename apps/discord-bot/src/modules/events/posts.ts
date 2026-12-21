import type { APIButtonComponent, APIComponentInContainer } from 'discord.js';
import { gallery, type Kit, type UiMessage } from '../../ui/index.js';
import {
  isFinal,
  isFlash,
  massTime,
  seatBuildId,
  seatBuildName,
  startTime,
  type EventDetail,
  type EventParticipant,
  type EventView,
} from './api.js';
import { dayHeading, dayKey, duration, shortDateTime, zonedParts } from './time.js';

/**
 * Public event messages (channel, thread, forum), built with the kit in the server's language.
 * The poller posts and edits them; the module reuses the card for private replies.
 */

/** Custom ids of the buttons and selects public messages carry (the module's own codecs). */
export interface EventIds {
  /** Join on the signup card; the poller finds the card in its thread by this id. */
  join(event: number): string;
  /**
   * Join on the other posts (announcement, reminder, start notice): the same signup, under its own
   * id so a reminder in the thread is never mistaken for the card.
   */
  signup(event: number): string;
  /** "Change build": the signup again, for someone already on the roster. */
  change(event: number): string;
  leave(event: number): string;
  roster(event: number): string;
  manage(event: number): string;
  remind(event: number): string;
  /** The "Open an event…" select of the calendar and the list. */
  open(): string;
}

export interface PostContext {
  kit: Kit;
  /** Server time zone, for day headings and forum titles. */
  timezone: string;
  ids: EventIds;
  /** The Discord server, for links to its voice channels; no voice link without it. */
  guildId?: string;
  /** "Updated at" of a card; tests pin it. */
  now?: Date;
}

/** Discord game terms, the same in both languages. */
const FILL = 'Fill';
const CTA = 'CTA';

/** Keeps a block under Discord's text limit with room for the rest of the card. */
const ROSTER_TEXT_LIMIT = 2600;

function roleMentions(kit: Kit, event: Pick<EventView, 'discord_role_ids'>): { line: string; ids: string[] } {
  const ids = [...new Set(event.discord_role_ids ?? [])];
  return { line: ids.map((id) => kit.mention.role(id)).join(' '), ids };
}

function area(kit: Kit, event: EventView): string {
  if (isFlash(event)) return kit.t('events.area.flash');
  return event.call_to_arms ? kit.t('events.area.cta') : kit.t('events.area.organized');
}

/** `⚡` flash, `📣` call to arms, `⚔️` organized event. */
export function eventIcon(event: Pick<EventView, 'event_kind' | 'call_to_arms'>): string {
  if (isFlash(event)) return '⚡';
  return event.call_to_arms ? '📣' : '⚔️';
}

function statusLabel(kit: Kit, event: Pick<EventView, 'status'>): string {
  return kit.t.lookup(`events.status.${event.status}`) ?? event.status;
}

/** `Mass at 20:30 · Comp **Main ZvZ** · Organized by Officer`. */
function detailsLine(kit: Kit, event: EventView & { active_comp_name?: string | null }): string {
  const parts: string[] = [kit.t('events.card.massAt', { time: kit.ts(massTime(event), 't') })];
  const comp = event.active_comp_name ?? event.comp_name;
  if (comp) parts.push(kit.t('events.card.comp', { comp: kit.plain(comp, 80) }));
  const minSets = event.min_sets?.trim();
  if (minSets) parts.push(kit.t('events.card.minSets', { sets: kit.plain(minSets, 16) }));
  if (event.regear) parts.push(kit.t('events.card.regear'));
  parts.push(kit.t('events.card.organizer', { name: kit.plain(event.created_by_username, 60) }));
  if (event.is_link && event.source_tenant_name) {
    parts.push(kit.t('events.card.sharedBy', { server: kit.plain(event.source_tenant_name, 60) }));
  }
  return parts.join(' · ');
}

function nameOf(kit: Kit, participant: EventParticipant): string {
  return kit.plain(participant.username, 40);
}

function cap(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** A link to a voice channel, when the server is known. */
function voiceButton(ctx: PostContext, channelId: string | null | undefined): APIButtonComponent | null {
  if (!channelId || !ctx.guildId) return null;
  return ctx.kit.linkButton(ctx.kit.t('events.card.voice'), `https://discord.com/channels/${ctx.guildId}/${channelId}`);
}

/** Join: `card` on the signup card itself, the `signup` id everywhere else. */
function joinButton(ctx: PostContext, event: EventView, where: 'card' | 'post' = 'card'): APIButtonComponent {
  const { kit, ids } = ctx;
  const customId = where === 'card' ? ids.join(event.id) : ids.signup(event.id);
  return kit.button({ label: kit.t(isFlash(event) ? 'events.flashCard.join' : 'events.card.join'), customId, tone: 'success' });
}

function leaveButton(ctx: PostContext, event: EventView): APIButtonComponent {
  const { kit } = ctx;
  return kit.button({ label: kit.t(isFlash(event) ? 'events.flashCard.leave' : 'events.card.leave'), customId: ctx.ids.leave(event.id), tone: 'danger' });
}

// Signed up out of the comp's capacity (`👥 3/20` in bold), or the count alone without one.
function seatsLine(event: EventDetail): string {
  const filled = event.participants?.length ?? 0;
  const capacity = event.active_comp_capacity;
  return capacity && capacity > 0 ? `👥 **${filled}**/${capacity}` : `👥 **${filled}**`;
}

/**
 * The roster grouped by build: every build of the active comp with its filled seats, then the
 * builds outside the comp, then Fill. The backend sends no role or party per participant, so the
 * card cannot group by those.
 */
export function rosterLines(kit: Kit, event: EventDetail): string[] {
  const participants = event.participants ?? [];
  const byBuild = new Map<number, EventParticipant[]>();
  const fill: EventParticipant[] = [];
  for (const participant of participants) {
    const id = seatBuildId(participant);
    if (id === null) fill.push(participant);
    else byBuild.set(id, [...(byBuild.get(id) ?? []), participant]);
  }
  const lines: string[] = [];
  const shown = new Set<number>();
  for (const build of event.comp_builds ?? []) {
    shown.add(build.build_id);
    const names = (byBuild.get(build.build_id) ?? []).map((p) => nameOf(kit, p));
    lines.push(`**${kit.plain(build.name, 60)}** \`${names.length}/${build.quantity}\` · ${names.join(', ') || '—'}`);
  }
  for (const [id, members] of byBuild) {
    if (shown.has(id)) continue;
    lines.push(`**${kit.plain(seatBuildName(members[0]), 60)}** \`${members.length}\` · ${members.map((p) => nameOf(kit, p)).join(', ')}`);
  }
  if (fill.length > 0) lines.push(`🎲 **${FILL}** \`${fill.length}\` · ${fill.map((p) => nameOf(kit, p)).join(', ')}`);
  return lines;
}

function finalCard(ctx: PostContext, event: EventDetail): UiMessage {
  const { kit, ids } = ctx;
  const cancelled = event.status === 'cancelled';
  let title: string | undefined;
  if (cancelled) title = `✖ ${kit.t('events.final.cancelled')}`;
  else if (event.started_at && event.stopped_at) {
    title = `🏁 ${kit.t('events.final.lasted', { duration: duration(Date.parse(event.stopped_at) - Date.parse(event.started_at)) })}`;
  }
  const facts = [`👥 ${kit.t.plural('events.final.participants', event.participants?.length ?? 0)}`];
  const battles = event.battles?.length ?? 0;
  if (battles > 0) facts.push(`⚔️ ${kit.t.plural('events.final.battles', battles)}`);
  const head = [
    kit.header(area(kit, event), statusLabel(kit, event)),
    `## ${eventIcon(event)} ${kit.plain(event.title, 200)}`,
    ...(title ? [`### ${title}`] : []),
    facts.join(' · '),
  ];
  return kit.card({
    tone: cancelled ? 'error' : 'denied',
    blocks: [kit.text(head.join('\n')), kit.separator()],
    actions: [
      kit.row(
        kit.button({ label: kit.t('events.card.roster'), customId: ids.roster(event.id) }),
        kit.openOnSite(`/events/${event.id}`, kit.t('events.card.report')),
      ),
    ],
    footer: kit.t('events.final.footer'),
  });
}

function flashCard(ctx: PostContext, event: EventDetail, ping: boolean): UiMessage {
  const { kit, ids } = ctx;
  if (isFinal(event.status)) return finalCard(ctx, event);
  const roles = roleMentions(kit, event);
  const names = (event.participants ?? []).map((p) => nameOf(kit, p));
  const coming = names.length > 0 ? cap(kit.t('events.flashCard.coming', { names: names.join(', ') }), ROSTER_TEXT_LIMIT) : kit.t('events.flashCard.nobody');
  const head = [
    kit.header(area(kit, event)),
    ...(ping && roles.line ? [roles.line] : []),
    `## ⚡ ${kit.plain(event.title, 200)}`,
    `### ⏳ ${kit.t('events.flashCard.leaves', { mass: kit.ts(massTime(event), 'R') })}`,
    `👥 ${kit.t.plural('events.flashCard.count', names.length)} · ${kit.t('events.flashCard.calledBy', { name: kit.plain(event.created_by_username, 60) })}`,
  ];
  const buttons = [joinButton(ctx, event), leaveButton(ctx, event)];
  if (!event.is_link) {
    buttons.push(
      kit.button({ label: kit.t('events.flashCard.ping'), customId: ids.remind(event.id) }),
      kit.button({ label: kit.t('events.card.manage'), customId: ids.manage(event.id) }),
    );
  }
  return kit.card({
    tone: 'warning',
    blocks: [kit.text(head.join('\n')), kit.separator(), kit.text(coming)],
    actions: [kit.row(...buttons)],
    mentions: ping ? { roles: roles.ids } : {},
  });
}

/**
 * The signup card: in the event thread, as the first message of a forum post (`ping: true`), and
 * privately for `/event view`. A finished event gets the final card.
 */
export function eventCard(ctx: PostContext, event: EventDetail, options: { ping?: boolean } = {}): UiMessage {
  const { kit, ids } = ctx;
  if (isFlash(event)) return flashCard(ctx, event, options.ping === true);
  if (isFinal(event.status)) return finalCard(ctx, event);
  const roles = roleMentions(kit, event);
  const start = startTime(event);
  const facts = [`⏳ ${kit.ts(start, 'R')}`, seatsLine(event)];
  if (event.discord_voice_channel_id) facts.push(`🔊 ${kit.mention.channel(event.discord_voice_channel_id)}`);
  const head = [
    kit.header(area(kit, event), statusLabel(kit, event)),
    ...(options.ping && roles.line ? [roles.line] : []),
    `## ${eventIcon(event)} ${kit.plain(event.title, 200)}`,
    `### 🕒 ${kit.ts(start, 'F')}`,
    facts.join(' · '),
    `-# ${detailsLine(kit, event)}`,
  ];
  const description = event.description?.trim();
  if (description) head.push(`> ${kit.plain(description, 300)}`);
  const lines = rosterLines(kit, event);
  const roster = lines.length > 0 ? cap(lines.join('\n'), ROSTER_TEXT_LIMIT) : kit.t('events.card.emptyRoster');
  const filled = event.participants?.length ?? 0;
  const capacity = event.active_comp_capacity;
  const time = kit.ts(ctx.now ?? new Date(), 'R');
  const buttons = [
    joinButton(ctx, event),
    kit.button({ label: kit.t('events.card.change'), customId: ids.change(event.id) }),
    leaveButton(ctx, event),
    ...(event.is_link ? [] : [kit.button({ label: kit.t('events.card.manage'), customId: ids.manage(event.id) })]),
  ];
  return kit.card({
    tone: event.call_to_arms ? 'error' : 'brand',
    blocks: [kit.text(head.join('\n')), kit.separator(), kit.text(roster), kit.separator()],
    actions: [kit.row(...buttons)],
    footer: capacity && capacity > 0
      ? kit.t('events.card.seats', { filled, capacity, time })
      : kit.t('events.card.signedUp', { filled, time }),
    mentions: options.ping ? { roles: roles.ids } : {},
  });
}

export interface AnnouncementOptions {
  /** Attachment name of the banner (`modules/events/banner.ts`) sent with the message, if any. */
  banner?: string | null;
}

/**
 * The announcement in the events channel: the event's banner, its name linking to the signup
 * thread (once the thread exists, else the website), the start date big, the countdown and how
 * many signed up, then Join and Leave with links to the thread and the website. A flash mass
 * announces with its card, buttons included.
 */
export function announcement(
  ctx: PostContext,
  event: EventDetail,
  threadUrl?: string | null,
  options: AnnouncementOptions = {},
): UiMessage {
  const { kit } = ctx;
  if (isFlash(event)) return flashCard(ctx, event, true);
  const roles = roleMentions(kit, event);
  const start = startTime(event);
  const siteUrl = kit.deepLink(`/events/${event.id}`);
  const count = event.participants?.length ?? 0;
  const capacity = event.active_comp_capacity;
  const signedUp = capacity && capacity > 0
    ? kit.t('events.announce.signedUpOf', { count, capacity })
    : kit.t.plural('events.announce.signedUp', count);
  const facts = [`⏳ ${kit.ts(start, 'R')}`, `👥 ${signedUp}`];
  if (event.discord_voice_channel_id) facts.push(`🔊 ${kit.mention.channel(event.discord_voice_channel_id)}`);
  const head = [
    kit.header(area(kit, event)),
    ...(roles.line ? [roles.line] : []),
    `## ${eventIcon(event)} [${kit.plain(event.title, 200)}](${threadUrl ?? siteUrl})`,
    `### 🕒 ${kit.ts(start, 'F')}`,
    facts.join(' · '),
    `-# ${detailsLine(kit, event)}`,
  ];
  const blocks: APIComponentInContainer[] = [];
  if (options.banner) {
    blocks.push(gallery([{ url: `attachment://${options.banner}`, description: kit.t('events.announce.banner', { title: kit.truncate(event.title, 200) }) }]));
  }
  blocks.push(kit.text(head.join('\n')), kit.separator());
  return kit.card({
    tone: event.call_to_arms ? 'error' : 'brand',
    blocks,
    actions: [
      kit.row(
        joinButton(ctx, event, 'post'),
        leaveButton(ctx, event),
        ...(threadUrl ? [kit.linkButton(kit.t('events.card.thread'), threadUrl)] : []),
        kit.linkButton(kit.t('events.card.site'), siteUrl),
      ),
    ],
    mentions: { roles: roles.ids },
  });
}

/** `ZvZ Wednesday · Wed 3 Dec, 21:00`, at most 100 characters (Discord's thread name cap). */
export function forumTitle(ctx: PostContext, event: EventView): string {
  const title = `${event.title.trim()} · ${shortDateTime(startTime(event), ctx.timezone, ctx.kit.locale)}`;
  return Array.from(title).slice(0, 100).join('');
}

/** `21:00`: the wall clock in the server zone, as the calendar's day headings are. */
function clock(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/**
 * The persistent calendar of a channel, one message per page: entries grouped by day (in the
 * server's time zone), each with its thread, and a select that opens an event's card privately.
 * The calendar feed has no participants, so no counts.
 */
export function calendarPages(
  ctx: PostContext,
  events: readonly EventView[],
  threadIds: Readonly<Record<string, string>>,
): UiMessage[] {
  const { kit, timezone } = ctx;
  const ordered = [...events]
    .filter((event) => event.status === 'scheduled' || event.status === 'live')
    .sort((a, b) => startTime(a).getTime() - startTime(b).getTime());

  type Day = { heading: string; lines: string[]; events: EventView[] };
  const pages: Day[][] = [];
  let page: Day[] = [];
  let size = 0;
  let lastKey = '';
  const PAGE_TEXT = 3000;
  const PAGE_DAYS = 15;
  for (const event of ordered) {
    const start = startTime(event);
    const key = dayKey(start, timezone);
    const thread = threadIds[String(event.id)];
    const parts = [`\`${clock(start, timezone)}\` ${eventIcon(event)} **${kit.plain(event.title, 120)}**`];
    if (event.call_to_arms && !isFlash(event)) parts.push(CTA);
    if (event.status === 'live') parts.push(`🟢 ${kit.t('events.calendar.live')}`);
    if (thread) parts.push(kit.mention.channel(thread));
    else if (event.status !== 'live') parts.push(kit.t('events.calendar.noThread'));
    const line = parts.join(' · ');
    const newDay = key !== lastKey || page.length === 0;
    const heading = `### ${dayHeading(start, timezone, kit.locale)}`;
    const cost = line.length + 1 + (newDay ? heading.length + 1 : 0);
    const eventsOnPage = page.reduce((sum, day) => sum + day.events.length, 0);
    if (page.length > 0 && (size + cost > PAGE_TEXT || eventsOnPage >= 25 || (newDay && page.length >= PAGE_DAYS))) {
      pages.push(page);
      page = [];
      size = 0;
    }
    if (key !== lastKey || page.length === 0) {
      page.push({ heading, lines: [], events: [] });
      size += heading.length + 1;
    }
    page[page.length - 1].lines.push(line);
    page[page.length - 1].events.push(event);
    size += line.length + 1;
    lastKey = key;
  }
  if (page.length > 0 || pages.length === 0) pages.push(page);

  const title = kit.t('events.calendar.title');
  return pages.map((days, index) => {
    const blocks: APIComponentInContainer[] = [
      kit.text([kit.header(kit.t('events.area.calendar')), `## ${title}`, `-# ${kit.t('events.calendar.zone', { timezone })}`].join('\n')),
      kit.separator(),
    ];
    if (days.length === 0) blocks.push(kit.text(kit.t('events.calendar.empty')));
    for (const day of days) blocks.push(kit.text([day.heading, ...day.lines].join('\n')));
    const listed = days.flatMap((day) => day.events);
    const actions = [];
    if (listed.length > 0) {
      blocks.push(kit.separator());
      actions.push(
        kit.selectRow({
          customId: ctx.ids.open(),
          placeholder: kit.t('events.calendar.pick'),
          options: kit.capOptions(listed).shown.map((event) => ({
            label: `${event.title} · ${shortDateTime(startTime(event), timezone, kit.locale)}`,
            value: String(event.id),
            emoji: eventIcon(event),
          })),
        }),
      );
    }
    return kit.card({
      blocks,
      actions,
      footer: pages.length > 1 ? kit.t('events.calendar.page', { page: index + 1, pages: pages.length }) : undefined,
    });
  });
}

/** The reminder in the event thread: automatic one hour before the mass, or the Ping action. */
export function reminderPost(ctx: PostContext, event: EventView, auto: boolean): UiMessage {
  const { kit } = ctx;
  const roles = roleMentions(kit, event);
  const mass = massTime(event);
  const head = [
    kit.miniHeader(kit.plain(event.title, 100), kit.t('events.area.reminder')),
    ...(roles.line ? [roles.line] : []),
    `## ${kit.t(auto ? 'events.reminder.autoTitle' : 'events.reminder.manualTitle')}`,
    `### ${kit.t(auto ? 'events.reminder.autoMass' : 'events.reminder.manualMass', { time: kit.ts(mass, auto ? 't' : 'R') })}`,
    kit.t(auto ? 'events.reminder.autoBody' : 'events.reminder.manualBody'),
  ];
  return kit.card({
    tone: 'warning',
    body: head.join('\n'),
    actions: [kit.row(joinButton(ctx, event, 'post'), leaveButton(ctx, event))],
    mentions: { roles: roles.ids },
  });
}

/** The call at mass time: who to ping, which voice channel, when it starts. */
export function massCall(ctx: PostContext, event: EventDetail, voiceChannelId: string): UiMessage {
  const { kit } = ctx;
  const roles = roleMentions(kit, event);
  const participants = event.participants ?? [];
  const users = [...new Set(participants.flatMap((p) => (p.discord_id ? [p.discord_id] : [])))];
  const unlinked = participants.filter((p) => !p.discord_id).map((p) => nameOf(kit, p));
  const ping = [roles.line, ...users.map((id) => kit.mention.user(id))].filter(Boolean).join(' ');
  const head = [
    kit.miniHeader(kit.plain(event.title, 100), kit.t('events.area.mass')),
    ...(ping ? [cap(ping, 1800)] : []),
    `## ${kit.t('events.mass.title')}`,
    `### ${kit.t('events.mass.voice', { voice: kit.mention.channel(voiceChannelId) })}`,
    kit.t('events.mass.start', { start: kit.ts(startTime(event), 'R') }),
    ...(unlinked.length > 0 ? [`-# ${cap(kit.t('events.mass.unlinked', { names: unlinked.join(', ') }), 1000)}`] : []),
  ];
  const voice = voiceButton(ctx, voiceChannelId);
  return kit.card({
    tone: 'warning',
    body: head.join('\n'),
    actions: voice ? [kit.row(voice)] : undefined,
    mentions: { roles: roles.ids, users },
  });
}

/** The notice when the event goes live. It pings nobody: the mass call already did. */
export function startedPost(ctx: PostContext, event: EventView, voiceChannelId: string | null): UiMessage {
  const { kit } = ctx;
  const head = [
    kit.miniHeader(kit.plain(event.title, 100)),
    `## ${kit.t('events.started.title')}`,
    ...(voiceChannelId ? [`### 🔊 ${kit.mention.channel(voiceChannelId)}`] : []),
    kit.t('events.started.body'),
  ];
  const voice = voiceButton(ctx, voiceChannelId);
  return kit.card({
    tone: 'success',
    body: head.join('\n'),
    actions: [kit.row(joinButton(ctx, event, 'post'), ...(voice ? [voice] : []))],
  });
}

/** The first message of an event's VOD forum post. */
export function vodPost(kit: Kit, event: EventView): UiMessage {
  return kit.card({ bare: true, body: kit.t('events.vodPost.body', { title: kit.plain(event.title, 200) }) });
}

/**
 * An edit that turns an older message (text, embeds) into this Components V2 one in place:
 * Discord refuses V2 components beside content or embeds, so both are cleared.
 */
export function asEdit(message: UiMessage): UiMessage & { content: null; embeds: [] } {
  return { ...message, content: null, embeds: [] };
}

/**
 * Whether a posted message is the signup card of `eventId`: it carries one of the card's own
 * buttons (`cardIds`: Join on live cards, Roster on final and website-signup cards) or the
 * pre-framework `event:join:` id.
 */
export function carriesSignupButton(components: unknown, eventId: number, cardIds: readonly string[]): boolean {
  const ids = new Set([`event:join:${eventId}`, ...cardIds]);
  const visit = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(visit);
    if (!node || typeof node !== 'object') return false;
    const record = node as Record<string, unknown>;
    const data = (record.data ?? {}) as Record<string, unknown>;
    const customId = record.customId ?? record.custom_id ?? data.custom_id;
    if (typeof customId === 'string' && ids.has(customId)) return true;
    return visit(record.components) || visit(record.accessory) || visit(data.components);
  };
  return visit(components);
}
