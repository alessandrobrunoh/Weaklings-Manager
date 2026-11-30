import type { APIComponentInContainer } from 'discord.js';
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
  /** Commands of other modules to suggest, already filtered to what the member can use. */
  quick: readonly string[];
  /** Website sections to link, already filtered to what the member can open. */
  links: { bank: boolean; events: boolean };
}

/** `/me profile`: the private card with bank, season, next event and warns. */
export function meProfileView(ui: Kit, input: MeProfileInput): UiMessage {
  const { t } = ui;
  const who = [
    input.link?.linked && input.link.albion_player_name
      ? t('users.me.profile.character', { name: ui.plain(input.link.albion_player_name, 40) })
      : t('users.me.profile.noCharacter'),
  ];
  if (input.profile?.role) who.push(t('users.me.profile.role', { role: ui.plain(input.profile.role, 40) }));

  const facts: string[] = [];
  if (input.balance) {
    const amount = ui.silver(input.balance.pending_total);
    facts.push(
      input.balance.requested_total > 0
        ? t('users.me.profile.bankRequested', { amount, requested: ui.silver(input.balance.requested_total) })
        : t('users.me.profile.bank', { amount }),
    );
  }
  if (input.season) {
    if (!input.season.season) facts.push(t('users.me.profile.noSeason'));
    else if (typeof input.season.rank === 'number' && input.season.rank > 0) {
      facts.push(t('users.me.profile.season', { level: input.season.level, rank: input.season.rank }));
    } else facts.push(t('users.me.profile.seasonNoRank', { level: input.season.level }));
  }
  if (input.metrics) {
    facts.push(
      input.metrics.next_event_title
        ? t('users.me.profile.nextEvent', {
            title: ui.plain(input.metrics.next_event_title, 60),
            when: input.metrics.next_event_at ? ui.ts(input.metrics.next_event_at, 'R') : '',
          }).trimEnd()
        : t('users.me.profile.noNextEvent'),
    );
  }
  if (input.warns !== null) {
    facts.push(input.warns === 0 ? t('users.me.profile.warnsNone') : t('users.me.profile.warns', { count: input.warns }));
  }

  const buttons = [];
  if (input.links.bank) buttons.push(ui.openOnSite('/bank', t('users.me.profile.bankButton')));
  if (input.links.events) buttons.push(ui.openOnSite('/events', t('users.me.profile.eventsButton')));
  buttons.push(ui.openOnSite('/profile', t('users.me.profile.siteButton')));

  return ui.card({
    tone: 'brand',
    area: t('users.me.area'),
    title: ui.plain(input.displayName, 60),
    body: who.join(' · '),
    blocks: facts.length > 0 ? [ui.separator(), ui.text(facts.join('\n'))] : [],
    actions: [ui.row(...buttons)],
    footer: input.quick.length > 0 ? t('users.me.profile.quick', { commands: input.quick.map((c) => `\`${c}\``).join(' · ') }) : undefined,
  });
}

/** `/me balance`: what the member can withdraw and what is already requested. */
export function meBalanceView(ui: Kit, balance: BalanceSummary): UiMessage {
  const { t } = ui;
  const lines: string[] = [];
  if (balance.pending_total > 0) lines.push(t.plural('users.me.balance.available', balance.pending_count));
  else lines.push(t('users.me.balance.nothing'));
  if (balance.requested_total > 0) {
    lines.push(t.plural('users.me.balance.requested', balance.requested_count, { amount: ui.silver(balance.requested_total) }));
  }
  return ui.card({
    tone: 'brand',
    area: t('users.me.balance.area'),
    title: t('users.me.balance.title', { amount: ui.silver(balance.pending_total) }),
    titleLevel: 2,
    body: lines.join('\n'),
    actions: [ui.row(ui.openOnSite('/bank'))],
    footer: balance.pending_total > 0 ? t('users.me.balance.hint') : undefined,
  });
}

function eventWhen(ui: Kit, event: EventSummary): string {
  const at = event.start_time_utc ?? event.event_date_utc;
  return at ? `${ui.ts(at, 'f')} (${ui.ts(at, 'R')})` : '—';
}

/** `/me events`: the next event the member joined, attendance, and what is coming up. */
export function meEventsView(ui: Kit, input: { metrics: MyMetrics | null; upcoming: readonly EventSummary[] | null }): UiMessage {
  const { t } = ui;
  const lines: string[] = [];
  const metrics = input.metrics;
  if (metrics) {
    lines.push(
      metrics.next_event_title
        ? t('users.me.events.next', {
            title: ui.plain(metrics.next_event_title, 60),
            when: metrics.next_event_at ? ui.ts(metrics.next_event_at, 'R') : '',
          }).trimEnd()
        : t('users.me.events.noNext'),
    );
    if (typeof metrics.attendance_rate === 'number') {
      lines.push(
        t('users.me.events.attendance', {
          rate: ui.num(metrics.attendance_rate, 0),
          streak: metrics.attendance_streak ?? 0,
        }),
      );
    }
  }
  const blocks: APIComponentInContainer[] = [];
  if (input.upcoming) {
    const upcoming = input.upcoming.map((event) =>
      t('users.me.events.upcomingLine', { title: ui.plain(event.title, 60), when: eventWhen(ui, event) }),
    );
    blocks.push(ui.separator(), ui.text(`${t('users.me.events.upcoming')}\n${ui.list(upcoming, t('users.me.events.upcomingEmpty'))}`));
  }
  return ui.card({
    tone: 'brand',
    area: t('users.me.events.area'),
    title: t('users.me.events.title'),
    body: lines.length > 0 ? lines.join('\n') : undefined,
    blocks,
    actions: [ui.row(ui.openOnSite('/events'))],
    footer: t('users.me.events.hint'),
  });
}

/** VODs listed by `/me vod`; the rest are on the website. */
const MAX_VODS = 10;

/** `/me vod`: the member's submitted VODs, newest first. */
export function meVodsView(ui: Kit, vods: readonly VodSummary[]): UiMessage {
  const { t } = ui;
  if (vods.length === 0) {
    return ui.notice('info', { title: t('users.me.vod.emptyTitle'), body: t('users.me.vod.emptyBody'), icon: false });
  }
  const sorted = [...vods].sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? '') || b.id - a.id);
  const shown = sorted.slice(0, MAX_VODS);
  const lines = shown.map((vod) =>
    t('users.me.vod.line', { date: vod.created_at ? ui.ts(vod.created_at, 'd') : '—', url: ui.truncate(vod.url.replace(/[<>\s]/g, ''), 200) }),
  );
  return ui.card({
    tone: 'brand',
    area: t('users.me.vod.area'),
    title: t.plural('users.me.vod.title', vods.length),
    body: lines.join('\n'),
    footer: vods.length > shown.length ? t('users.me.vod.more', { shown: shown.length, total: vods.length }) : undefined,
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
  /** Suggest `/warn list` (the officer holds `warns.view`). */
  warnHint: boolean;
}

/** `/member view` and Apps → Profile: the member card, with the actions the officer may take. */
export function memberCardView(ui: Kit, input: MemberCardInput): UiMessage {
  const { t } = ui;
  const who = [
    input.link?.linked && input.link.albion_player_name
      ? t('users.card.character', { name: ui.plain(input.link.albion_player_name, 40) })
      : t('users.card.noCharacter'),
    t('users.card.role', { role: ui.plain(input.profile.role, 40) }),
  ];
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

  const lines = [who.join(' · ')];
  if (facts.length > 0) lines.push(facts.join(' · '));
  if (input.profile.blocked) {
    lines.push(
      t('users.card.blocked', {
        by: input.profile.blocked_by ? ui.plain(input.profile.blocked_by, 40) : '—',
        when: input.profile.blocked_at ? ui.ts(input.profile.blocked_at, 'R') : '',
      }).trimEnd(),
    );
    if (input.profile.blocked_reason) lines.push(t('users.card.blockedReason', { reason: ui.plain(input.profile.blocked_reason, 200) }));
  }

  const buttons = [];
  if (input.rolesId) buttons.push(ui.button({ label: t('users.card.rolesButton'), customId: input.rolesId }));
  if (input.weaponsId) buttons.push(ui.button({ label: t('users.card.weaponsButton'), customId: input.weaponsId }));
  if (input.profile.blocked) {
    if (input.unblockId) buttons.push(ui.button({ label: t('users.card.unblockButton'), customId: input.unblockId }));
  } else if (input.blockId) {
    buttons.push(ui.button({ label: t('users.card.blockButton'), customId: input.blockId, tone: 'danger' }));
  }
  buttons.push(ui.openOnSite(`/users/${input.userId}`));

  return ui.card({
    tone: input.profile.blocked ? 'denied' : 'brand',
    title: ui.mention.user(input.discordId),
    body: lines.join('\n'),
    actions: [ui.row(...buttons)],
    footer: input.warnHint ? t('users.card.warnHint') : undefined,
  });
}

export function notMemberView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('users.notMember.title', { user: ui.mention.user(discordId) }),
    body: ui.t('users.notMember.body'),
  });
}

// ── Roles ───────────────────────────────────────────────────────────────────

export type RolesMode = 'set' | 'add' | 'remove';

export interface RolesInput {
  discordId: string;
  roles: MemberRoles;
  mode: RolesMode;
  /** Custom id of the select. */
  customId: string;
  /** What the last pick changed, shown above the select. */
  changed?: { added: readonly string[]; removed: readonly string[] };
}

/** The roles the select offers in each mode. */
export function selectableRoles(roles: MemberRoles, mode: RolesMode): RoleAssignment[] {
  const assignable = [...roles.roles].filter((r) => r.assignable).sort((a, b) => b.priority - a.priority);
  if (mode === 'add') return assignable.filter((r) => !r.held);
  if (mode === 'remove') return assignable.filter((r) => r.held);
  return assignable;
}

function roleNames(ui: Kit, names: readonly string[]): string {
  return names.map((n) => `**${ui.plain(n, 40)}**`).join(', ');
}

/** The roles of a member and a select of the site's roles, as the officer may change them. */
export function rolesView(ui: Kit, input: RolesInput): UiMessage {
  const { t } = ui;
  const user = ui.mention.user(input.discordId);
  if (!input.roles.discord_id) {
    return ui.notice('info', { title: t('users.roles.noDiscordTitle'), body: t('users.roles.noDiscordBody') });
  }
  const options = selectableRoles(input.roles, input.mode);
  const status: string[] = [];
  if (input.changed) {
    if (input.changed.added.length > 0) status.push(t('users.roles.added', { roles: roleNames(ui, input.changed.added) }));
    if (input.changed.removed.length > 0) status.push(t('users.roles.removed', { roles: roleNames(ui, input.changed.removed) }));
    if (status.length === 0) status.push(t('users.roles.unchanged'));
  }
  if (options.length === 0 && input.mode !== 'set') {
    const key = input.mode === 'add' ? 'noneToAdd' : 'noneToRemove';
    return ui.notice('info', {
      title: t(`users.roles.${key}Title`),
      body: [...status.map((s) => `✅ ${s}`), t(`users.roles.${key}Body`, { user })].join('\n'),
      icon: false,
    });
  }

  const held = [...input.roles.roles]
    .filter((r) => r.held)
    .sort((a, b) => b.priority - a.priority)
    .map((r) => (r.is_staff ? `**${ui.plain(r.role_name, 40)}** (${t('users.roles.staffAuto')})` : `**${ui.plain(r.role_name, 40)}**`));
  const pick = { set: 'pickSet', add: 'pickAdd', remove: 'pickRemove' } as const;
  const placeholder = { set: 'placeholderSet', add: 'placeholderAdd', remove: 'placeholderRemove' } as const;
  const lines = [
    held.length > 0 ? t('users.roles.held', { roles: held.join(', ') }) : t('users.roles.heldNone'),
    t(`users.roles.${pick[input.mode]}`),
  ];
  if (status.length > 0) lines.unshift(...status.map((s) => `✅ ${s}`));

  const actions = [];
  if (options.length > 0) {
    const { shown } = ui.capOptions(options);
    actions.push(
      ui.selectRow({
        customId: input.customId,
        placeholder: t(`users.roles.${placeholder[input.mode]}`),
        options: shown.map((role) => ({
          label: ui.truncate(role.role_name, 100),
          value: role.role_id,
          description: t(role.discord_role_id ? 'users.roles.linked' : 'users.roles.unlinked'),
          default: input.mode === 'set' && role.held ? true : undefined,
        })),
        ...(input.mode === 'set' ? { minValues: 0, maxValues: shown.length } : {}),
      }),
    );
  }
  return ui.card({
    tone: 'brand',
    title: t('users.roles.title', { user }),
    body: lines.join('\n'),
    actions,
    footer: t('users.roles.note'),
  });
}

// ── Block ───────────────────────────────────────────────────────────────────

export function blockConfirmCopy(t: Translator, discordId: string): ConfirmCopy {
  const user = `<@${discordId}>`;
  return { title: t('users.block.confirmTitle', { user }), body: t('users.block.confirmBody'), confirmLabel: t('users.block.confirmButton') };
}

export function unblockConfirmCopy(t: Translator, discordId: string): ConfirmCopy {
  const user = `<@${discordId}>`;
  return { title: t('users.unblock.confirmTitle', { user }), body: t('users.unblock.confirmBody'), confirmLabel: t('users.unblock.confirmButton') };
}

export function blockedView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('success', { title: ui.t('users.block.doneTitle', { user: ui.mention.user(discordId) }), body: ui.t('users.block.doneBody') });
}

export function unblockedView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('success', { title: ui.t('users.unblock.doneTitle', { user: ui.mention.user(discordId) }), body: ui.t('users.unblock.doneBody') });
}

// ── Weapons ─────────────────────────────────────────────────────────────────

/** A select value of the certification step: `1:{weapon_key}` certifies, `0:{weapon_key}` withdraws. */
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

export interface WeaponsInput {
  discordId: string;
  userId: number;
  weapons: readonly MemberWeapon[];
  /** The weapon picked in the first select. */
  picked: string | null;
  pickId: string;
  certId: string;
  /** What the last certification did. */
  done?: { weapon: string; certified: boolean };
}

/** The certification view: pick one of the member's weapons, then certify it or withdraw it. */
export function weaponsView(ui: Kit, input: WeaponsInput): UiMessage {
  const { t } = ui;
  const user = ui.mention.user(input.discordId);
  if (input.weapons.length === 0) {
    return ui.notice('info', {
      title: t('users.weapons.emptyTitle', { user }),
      body: t('users.weapons.emptyBody'),
      icon: false,
      actions: [ui.row(ui.openOnSite(`/users/${input.userId}`))],
    });
  }
  const declared = input.weapons.filter((w) => w.proficiency).length;
  const certified = input.weapons.filter((w) => w.certified).length;
  const lines: string[] = [];
  if (input.done) {
    lines.push(`✅ ${t(input.done.certified ? 'users.weapons.doneOn' : 'users.weapons.doneOff', { weapon: ui.plain(input.done.weapon, 40) })}`);
  }
  lines.push(t('users.weapons.summary', { declared, certified }), t('users.weapons.intro'));

  const { shown, hidden } = ui.capOptions(input.weapons);
  const blocks: APIComponentInContainer[] = [
    ui.selectRow({
      customId: input.pickId,
      placeholder: t('users.weapons.placeholder'),
      options: shown.map((w) => ({
        label: ui.truncate(w.weapon_name, 100),
        value: w.weapon_key,
        description: [levelLabel(t, w), w.certified ? t('users.weapons.certified') : null, w.locked ? t('users.weapons.locked') : null]
          .filter(Boolean)
          .join(' · '),
        default: w.weapon_key === input.picked ? true : undefined,
      })),
    }),
  ];
  const picked = input.weapons.find((w) => w.weapon_key === input.picked);
  if (picked) {
    const status = picked.locked
      ? t('users.weapons.statusLocked')
      : picked.certified
        ? picked.certified_by_name
          ? t('users.weapons.statusCertifiedBy', { name: ui.plain(picked.certified_by_name, 40) })
          : t('users.weapons.statusCertified')
        : t('users.weapons.statusNot');
    blocks.push(ui.text(t('users.weapons.picked', { weapon: ui.plain(picked.weapon_name, 40), level: levelLabel(t, picked), status })));
    if (!picked.locked) {
      blocks.push(
        ui.selectRow({
          customId: input.certId,
          placeholder: t('users.weapons.certPlaceholder'),
          options: [
            { label: t('users.weapons.certOn'), description: t('users.weapons.certOnHint'), value: certValue(true, picked.weapon_key), default: picked.certified || undefined },
            { label: t('users.weapons.certOff'), description: t('users.weapons.certOffHint'), value: certValue(false, picked.weapon_key), default: !picked.certified || undefined },
          ],
        }),
      );
    }
  }
  const footer = [t('users.weapons.siteHint')];
  if (hidden > 0) footer.unshift(t('users.weapons.more', { count: hidden }));
  return ui.card({
    tone: 'brand',
    title: t('users.weapons.title', { user }),
    body: lines.join('\n'),
    blocks,
    actions: [ui.row(ui.openOnSite(`/users/${input.userId}`))],
    footer: footer.join(' '),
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
