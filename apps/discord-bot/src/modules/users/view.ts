import type { APIComponentInContainer, APIModalInteractionResponseCallbackData } from 'discord.js';
import type { Translator } from '../../copy/index.js';
import type { ConfirmCopy } from '../../framework/index.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import type {
  AlbionLinkStatus,
  BalanceSummary,
  EventSummary,
  MemberProfile,
  MemberRoles,
  MemberWeapon,
  MyMetrics,
  RoleAssignment,
  VodSummary,
} from './api.js';

/** Season figures `/me` and the member card read (a subset of the progression snapshot). */
export interface SeasonFacts {
  season?: { name: string } | null;
  level: number;
  rank?: number | null;
}

/** Field ids of the forms. */
export const VOD_FIELDS = { url: 'url' } as const;
export const BLOCK_FIELDS = { reason: 'reason' } as const;

function characterName(ui: Kit, link: AlbionLinkStatus | null): string | null {
  return link?.linked && link.albion_player_name ? ui.plain(link.albion_player_name, 40) : null;
}

// ── /me ─────────────────────────────────────────────────────────────────────

export interface MeProfileInput {
  displayName: string;
  profile: MemberProfile | null;
  link: AlbionLinkStatus | null;
  balance: BalanceSummary | null;
  season: SeasonFacts | null;
  metrics: MyMetrics | null;
  /** Active warns, or `null` when the member cannot read warns. */
  warns: number | null;
  /** Custom ids of the panel's buttons; `null` hides one (its module is off or out of reach). */
  buttons: { bank: string | null; xp: string | null; events: string | null; vod: string | null };
}

/** `/me`: the private panel; each line has its button (Bank · XP · Events · VOD). */
export function meProfileView(ui: Kit, input: MeProfileInput): UiMessage {
  const { t } = ui;
  const character = characterName(ui, input.link);
  const who = [character ?? t('users.me.noCharacter')];
  if (input.profile?.role) who.push(ui.plain(input.profile.role, 40));

  const facts: string[] = [];
  if (input.balance) {
    const amount = ui.silver(input.balance.pending_total);
    facts.push(
      input.balance.requested_total > 0
        ? t('users.me.bankRequested', { amount, requested: ui.silver(input.balance.requested_total) })
        : t('users.me.bank', { amount }),
    );
  }
  if (input.season) {
    if (!input.season.season) facts.push(t('users.me.noSeason'));
    else if (typeof input.season.rank === 'number' && input.season.rank > 0) {
      facts.push(t('users.me.season', { level: input.season.level, rank: input.season.rank }));
    } else facts.push(t('users.me.seasonNoRank', { level: input.season.level }));
  }
  if (input.metrics) {
    facts.push(
      input.metrics.next_event_title
        ? t('users.me.nextEvent', {
            title: ui.plain(input.metrics.next_event_title, 60),
            when: input.metrics.next_event_at ? ui.ts(input.metrics.next_event_at, 'R') : '',
          }).trimEnd()
        : t('users.me.noNextEvent'),
    );
  }
  if (input.warns !== null) facts.push(input.warns === 0 ? t('users.me.warnsNone') : t.plural('users.me.warns', input.warns));

  const panel = [];
  if (!character) panel.push(ui.openOnSite('/profile', t('users.me.linkButton')));
  const { bank, xp, events, vod } = input.buttons;
  if (bank) panel.push(ui.button({ label: t('users.me.bankButton'), customId: bank }));
  if (xp) panel.push(ui.button({ label: t('users.me.xpButton'), customId: xp }));
  if (events) panel.push(ui.button({ label: t('users.me.eventsButton'), customId: events }));
  if (vod) panel.push(ui.button({ label: t('users.me.vodButton'), customId: vod }));
  const actions = [];
  if (panel.length > 0) actions.push(ui.row(...panel));
  if (character) actions.push(ui.row(ui.openOnSite('/profile', t('users.me.siteButton'))));

  const blocks: APIComponentInContainer[] = [ui.separator()];
  if (facts.length > 0) blocks.push(ui.text(facts.join('\n')), ui.separator());
  return ui.card({
    tone: 'brand',
    area: t('users.me.area'),
    title: t('users.me.title', { name: ui.plain(input.displayName, 60) }),
    titleLevel: 2,
    body: `### ${who.join(' · ')}`,
    blocks,
    actions,
  });
}

function eventWhen(ui: Kit, event: EventSummary): string {
  const at = event.start_time_utc ?? event.event_date_utc;
  return at ? ui.ts(at, 'f') : '—';
}

/**
 * `/me` → Events: the next event the member joined, attendance, and what is coming up. Each
 * event links to its page: organized events and calls to arms are signed up for on the website.
 */
export function meEventsView(ui: Kit, input: { metrics: MyMetrics | null; upcoming: readonly EventSummary[] | null }): UiMessage {
  const { t } = ui;
  const lines: string[] = [];
  const metrics = input.metrics;
  lines.push(
    metrics?.next_event_title
      ? `### ${t('users.events.next', {
          title: ui.plain(metrics.next_event_title, 60),
          when: metrics.next_event_at ? ui.ts(metrics.next_event_at, 'R') : '',
        }).trimEnd()}`
      : `### ${t('users.events.none')}`,
  );
  if (metrics && typeof metrics.attendance_rate === 'number') {
    lines.push(t('users.events.attendance', { rate: ui.num(metrics.attendance_rate, 0), streak: metrics.attendance_streak ?? 0 }));
  }
  const blocks: APIComponentInContainer[] = [];
  if (input.upcoming) {
    blocks.push(ui.separator());
    if (input.upcoming.length === 0) blocks.push(ui.text(t('users.events.empty')));
    for (const event of input.upcoming) {
      blocks.push(
        ui.section(
          t('users.events.line', { title: ui.plain(event.title, 60), when: eventWhen(ui, event) }),
          ui.linkButton(t('users.events.open'), ui.deepLink(`/events/${event.id}`)),
        ),
      );
    }
  }
  return ui.card({
    tone: 'brand',
    area: t('users.events.area'),
    title: t('users.events.title'),
    titleLevel: 2,
    body: lines.join('\n'),
    blocks,
    footer: input.upcoming && input.upcoming.length > 0 ? t('users.events.note') : undefined,
  });
}

/** VODs listed by `/me` → VOD; the rest are on the website. */
const MAX_VODS = 10;

/** `/me` → VOD: the member's submitted VODs, newest first, with "Submit a VOD". */
export function meVodsView(ui: Kit, vods: readonly VodSummary[], submitId: string): UiMessage {
  const { t } = ui;
  const submit = ui.row(ui.button({ label: t('users.vod.submit'), customId: submitId, tone: 'primary' }));
  if (vods.length === 0) {
    return ui.card({ tone: 'info', area: t('users.vod.area'), compact: true, title: t('users.vod.emptyTitle'), actions: [submit] });
  }
  const sorted = [...vods].sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? '') || b.id - a.id);
  const shown = sorted.slice(0, MAX_VODS);
  const lines = shown.map((vod) =>
    t('users.vod.line', { date: vod.created_at ? ui.ts(vod.created_at, 'd') : '—', url: ui.truncate(vod.url.replace(/[<>\s]/g, ''), 200) }),
  );
  return ui.card({
    tone: 'brand',
    area: t('users.vod.area'),
    title: t.plural('users.vod.title', vods.length),
    titleLevel: 2,
    blocks: [ui.separator(), ui.text(lines.join('\n'))],
    actions: [submit],
    footer: vods.length > shown.length ? t('users.vod.more', { shown: shown.length, total: vods.length }) : undefined,
  });
}

/** The VOD form: the video link, sent from the member's own post in the VOD forum. */
export function vodFormView(ui: Kit, customId: string): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(customId, t('users.vod.formTitle'), [
    ui.textField({ customId: VOD_FIELDS.url, label: t('users.vod.urlLabel'), placeholder: t('users.vod.urlHint'), maxLength: 500 }),
  ]);
}

/** "Submit a VOD" outside the member's own post: where to go instead. */
export function vodWrongPlaceView(ui: Kit, forumId: string | null): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'info',
    area: t('users.vod.area'),
    compact: true,
    title: t('users.vod.wrongPlaceTitle'),
    body: t('users.vod.wrongPlaceBody', { forum: forumId ? `<#${forumId}>` : t('users.vod.forumFallback') }),
  });
}

export function vodDoneView(ui: Kit, url: string): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'success',
    area: t('users.vod.area'),
    compact: true,
    title: t('users.vod.doneTitle'),
    body: t('users.vod.doneBody', { url: ui.truncate(url.replace(/[<>\s]/g, ''), 200) }),
  });
}

// ── /member ─────────────────────────────────────────────────────────────────

export interface MemberCardInput {
  discordId: string;
  userId: number;
  profile: MemberProfile;
  link: AlbionLinkStatus | null;
  season: SeasonFacts | null;
  /** Active warns and the threshold, when the officer may read warns. */
  warns: { active: number; threshold: number | null } | null;
  balance: BalanceSummary | null;
  /** Custom ids of the buttons the officer may use; `null` hides one. */
  rolesId: string | null;
  weaponsId: string | null;
  blockId: string | null;
  unblockId: string | null;
}

/** `/member` and Apps → Member: the member card, with the actions the officer may take. */
export function memberCardView(ui: Kit, input: MemberCardInput): UiMessage {
  const { t } = ui;
  const blocked = Boolean(input.profile.blocked);
  const who = [characterName(ui, input.link) ?? t('users.card.noCharacter'), ui.plain(input.profile.role, 40)];
  const lines = [`### ${who.join(' · ')}`];
  const facts: string[] = [];
  if (input.warns) {
    facts.push(
      input.warns.threshold !== null
        ? t('users.card.warnsOf', { active: input.warns.active, threshold: input.warns.threshold })
        : t('users.card.warns', { active: input.warns.active }),
    );
  }
  if (input.season?.season) facts.push(t('users.card.level', { level: input.season.level }));
  if (input.balance) facts.push(t('users.card.balance', { amount: ui.silver(input.balance.pending_total) }));
  if (facts.length > 0) lines.push(facts.join(' · '));
  if (blocked) {
    const parts = [
      t('users.card.blocked', {
        by: input.profile.blocked_by ? ui.plain(input.profile.blocked_by, 40) : '—',
        when: input.profile.blocked_at ? ui.ts(input.profile.blocked_at, 'R') : '',
      }).trimEnd(),
    ];
    if (input.profile.blocked_reason) parts.push(t('users.card.blockedReason', { reason: ui.plain(input.profile.blocked_reason, 200) }));
    lines.push(parts.join(' · '));
  }

  const buttons = [];
  if (input.rolesId) buttons.push(ui.button({ label: t('users.card.rolesButton'), customId: input.rolesId }));
  if (input.weaponsId) buttons.push(ui.button({ label: t('users.card.weaponsButton'), customId: input.weaponsId }));
  if (blocked) {
    if (input.unblockId) buttons.push(ui.button({ label: t('users.card.unblockButton'), customId: input.unblockId, tone: 'success' }));
  } else if (input.blockId) {
    buttons.push(ui.button({ label: t('users.card.blockButton'), customId: input.blockId, tone: 'danger' }));
  }
  const site = ui.openOnSite(`/users/${input.userId}`, t('users.card.siteButton'));
  // A blocked card keeps everything on one row, as there are fewer buttons.
  const actions = blocked || buttons.length === 0 ? [ui.row(...buttons, site)] : [ui.row(...buttons), ui.row(site)];

  return ui.card({
    tone: blocked ? 'denied' : 'brand',
    area: t('users.member.area'),
    headerExtra: blocked ? [t('users.member.blockedHeader')] : undefined,
    title: t(blocked ? 'users.card.titleBlocked' : 'users.card.title', { user: ui.mention.user(input.discordId) }),
    titleLevel: 2,
    body: lines.join('\n'),
    blocks: [ui.separator()],
    actions,
  });
}

export function notMemberView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('users.notMember.title', { user: ui.mention.user(discordId) }),
    body: ui.t('users.notMember.body'),
  });
}

/** A private card under the member card: `-# ⚔ Member · {part}`. */
function memberPart(ui: Kit, part: string | null, input: { tone?: 'brand' | 'success' | 'info' | 'warning'; title: string; body?: string; blocks?: APIComponentInContainer[]; actions?: Parameters<Kit['card']>[0]['actions']; footer?: string }): UiMessage {
  return ui.card({
    tone: input.tone ?? 'brand',
    area: ui.t('users.member.area'),
    compact: true,
    headerExtra: part ? [part] : undefined,
    title: input.title,
    body: input.body,
    blocks: input.blocks,
    actions: input.actions,
    footer: input.footer,
  });
}

// ── Roles ───────────────────────────────────────────────────────────────────

export interface RolesInput {
  discordId: string;
  roles: MemberRoles;
  /** Custom id of the select. */
  customId: string;
  /** What the last pick changed, shown above the select. */
  changed?: { added: readonly string[]; removed: readonly string[] };
}

/** The roles the select offers: every role the officer may assign, highest first. */
export function selectableRoles(roles: MemberRoles): RoleAssignment[] {
  return [...roles.roles].filter((r) => r.assignable).sort((a, b) => b.priority - a.priority);
}

function roleNames(ui: Kit, names: readonly string[]): string {
  return names.map((n) => `**${ui.plain(n, 40)}**`).join(', ');
}

/**
 * The roles of a member as one multi-select: checking a role adds it, unchecking removes it.
 * Staff roles are automatic and listed above it.
 */
export function rolesView(ui: Kit, input: RolesInput): UiMessage {
  const { t } = ui;
  const user = ui.mention.user(input.discordId);
  const part = t('users.roles.header');
  if (!input.roles.discord_id) {
    return memberPart(ui, part, { tone: 'info', title: t('users.roles.noDiscordTitle'), body: t('users.roles.noDiscordBody') });
  }
  const lines: string[] = [];
  if (input.changed) {
    const status: string[] = [];
    if (input.changed.added.length > 0) status.push(t('users.roles.added', { roles: roleNames(ui, input.changed.added) }));
    if (input.changed.removed.length > 0) status.push(t('users.roles.removed', { roles: roleNames(ui, input.changed.removed) }));
    lines.push(status.length > 0 ? status.join(' · ') : t('users.roles.unchanged'));
  }
  const automatic = [...input.roles.roles]
    .filter((r) => r.held && !r.assignable)
    .sort((a, b) => b.priority - a.priority)
    .map((r) => t('users.roles.staffAuto', { role: ui.plain(r.role_name, 40) }));
  lines.push(...automatic);

  const options = selectableRoles(input.roles);
  if (options.length === 0) {
    return memberPart(ui, part, { title: t('users.roles.title', { user }), body: [...lines, t('users.roles.noneBody')].join('\n') });
  }
  const { shown } = ui.capOptions(options);
  return memberPart(ui, part, {
    title: t('users.roles.title', { user }),
    body: lines.length > 0 ? lines.join('\n') : undefined,
    blocks: [
      ui.selectRow({
        customId: input.customId,
        placeholder: t('users.roles.placeholder'),
        options: shown.map((role) => ({
          label: ui.truncate(role.role_name, 100),
          value: role.role_id,
          description: t(role.discord_role_id ? 'users.roles.linked' : 'users.roles.unlinked'),
          default: role.held || undefined,
        })),
        minValues: 0,
        maxValues: shown.length,
      }),
    ],
    footer: input.changed ? undefined : t('users.roles.note'),
  });
}

// ── Block ───────────────────────────────────────────────────────────────────

/** The block form: an optional reason; the confirmation follows it. */
export function blockFormView(ui: Kit, customId: string): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(customId, t('users.block.formTitle'), [
    ui.textField({
      customId: BLOCK_FIELDS.reason,
      label: t('users.block.reasonLabel'),
      placeholder: t('users.block.reasonHint'),
      required: false,
      paragraph: true,
      maxLength: 500,
    }),
  ]);
}

export function blockConfirmCopy(t: Translator, discordId: string): ConfirmCopy {
  const user = `<@${discordId}>`;
  return { title: t('users.block.confirmTitle', { user }), body: t('users.block.confirmBody'), confirmLabel: t('users.block.confirmButton') };
}

export function unblockConfirmCopy(t: Translator, discordId: string): ConfirmCopy {
  const user = `<@${discordId}>`;
  return { title: t('users.unblock.confirmTitle', { user }), body: t('users.unblock.confirmBody'), confirmLabel: t('users.unblock.confirmButton') };
}

/** After a block: "↩ Undo" right away (it asks for confirmation like any unblock). */
export function blockedView(ui: Kit, discordId: string, undoId: string): UiMessage {
  const { t } = ui;
  return memberPart(ui, null, {
    tone: 'success',
    title: t('users.block.doneTitle', { user: ui.mention.user(discordId) }),
    actions: [ui.row(ui.button({ label: t('users.block.undo'), customId: undoId }))],
  });
}

/** After an unblock: back to the card. */
export function unblockedView(ui: Kit, discordId: string, cardId: string): UiMessage {
  const { t } = ui;
  return memberPart(ui, null, {
    tone: 'success',
    title: t('users.unblock.doneTitle', { user: ui.mention.user(discordId) }),
    body: t('users.unblock.doneBody'),
    actions: [ui.row(ui.button({ label: t('users.unblock.card'), customId: cardId }))],
  });
}

// ── Weapons ─────────────────────────────────────────────────────────────────

/** A select value of the old certification step: `1:{weapon_key}` certifies, `0:{weapon_key}` withdraws. */
export function certValue(certified: boolean, weaponKey: string): string {
  return `${certified ? '1' : '0'}:${weaponKey}`;
}

export function parseCertValue(value: string | undefined): { certified: boolean; weaponKey: string } | null {
  const match = value ? /^([01]):(.+)$/.exec(value) : null;
  return match ? { certified: match[1] === '1', weaponKey: match[2] } : null;
}

function levelLabel(t: Translator, weapon: MemberWeapon): string {
  return t(weapon.proficiency === 'main' ? 'users.weapons.level.main' : weapon.proficiency === 'basic' ? 'users.weapons.level.basic' : 'users.weapons.level.none');
}

/** The state of a weapon as the icon of its option: certified, locked, declared. */
function weaponIcon(weapon: MemberWeapon): string {
  if (weapon.locked) return '🔒';
  return weapon.certified ? '✅' : '📋';
}

export interface WeaponsInput {
  discordId: string;
  userId: number;
  weapons: readonly MemberWeapon[];
  /** The weapon picked in the select. */
  picked: string | null;
  pickId: string;
  /** Custom id of "Certified" (`true`) and "Not certified" (`false`) for the picked weapon. */
  certId: (weaponKey: string, certified: boolean) => string;
  /** What the last certification did. */
  done?: { weapon: string; certified: boolean };
}

/** The certification view: pick one of the member's weapons, then Certified or Not certified. */
export function weaponsView(ui: Kit, input: WeaponsInput): UiMessage {
  const { t } = ui;
  const user = ui.mention.user(input.discordId);
  const part = t('users.weapons.header');
  const site = ui.openOnSite(`/users/${input.userId}`, t('users.weapons.siteButton'));
  if (input.weapons.length === 0) {
    return memberPart(ui, part, {
      tone: 'info',
      title: t('users.weapons.emptyTitle', { user }),
      body: t('users.weapons.emptyBody'),
      actions: [ui.row(site)],
    });
  }
  const declared = input.weapons.filter((w) => w.proficiency).length;
  const certified = input.weapons.filter((w) => w.certified).length;
  const lines: string[] = [];
  if (input.done) {
    lines.push(t(input.done.certified ? 'users.weapons.doneOn' : 'users.weapons.doneOff', { weapon: ui.plain(input.done.weapon, 40) }));
  }
  lines.push(t('users.weapons.summary', { declared, certified }));

  const { shown, hidden } = ui.capOptions(input.weapons);
  const blocks: APIComponentInContainer[] = [
    ui.selectRow({
      customId: input.pickId,
      placeholder: t('users.weapons.placeholder'),
      options: shown.map((w) => ({
        label: ui.truncate(`${weaponIcon(w)} ${w.weapon_name}`, 100),
        value: w.weapon_key,
        description: [levelLabel(t, w), w.certified ? t('users.weapons.certified') : null, w.locked ? t('users.weapons.locked') : null]
          .filter(Boolean)
          .join(' · '),
        default: w.weapon_key === input.picked ? true : undefined,
      })),
    }),
  ];
  const actions = [];
  const picked = input.weapons.find((w) => w.weapon_key === input.picked);
  if (picked?.locked) {
    blocks.push(ui.text(t('users.weapons.lockedLine', { weapon: ui.plain(picked.weapon_name, 40) })));
    actions.push(ui.row(site));
  } else if (picked) {
    const status = picked.certified
      ? picked.certified_by_name
        ? t('users.weapons.statusCertifiedBy', { name: ui.plain(picked.certified_by_name, 40) })
        : t('users.weapons.statusCertified')
      : t('users.weapons.statusNot');
    blocks.push(ui.text(t('users.weapons.picked', { weapon: ui.plain(picked.weapon_name, 40), level: levelLabel(t, picked), status })));
    actions.push(
      ui.row(
        ui.button({ label: t('users.weapons.certOn'), customId: input.certId(picked.weapon_key, true), tone: 'success', disabled: picked.certified }),
        ui.button({ label: t('users.weapons.certOff'), customId: input.certId(picked.weapon_key, false), tone: 'danger', disabled: !picked.certified }),
      ),
    );
  }
  return memberPart(ui, part, {
    title: t('users.weapons.title', { user }),
    body: lines.join('\n'),
    blocks,
    actions,
    footer: hidden > 0 ? t('users.weapons.more', { count: hidden }) : undefined,
  });
}

export function selfCertifyView(ui: Kit): UiMessage {
  return ui.notice('warning', { title: ui.t('users.weapons.selfTitle'), body: ui.t('users.weapons.selfBody') });
}

export function lockedWeaponView(ui: Kit, weapon: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('users.weapons.lockedTitle', { weapon: ui.plain(weapon, 40) }),
    body: ui.t('users.weapons.lockedBody'),
  });
}
