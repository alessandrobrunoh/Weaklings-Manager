import { resolveInternalUserId } from '../../api/resolve-user.js';
import {
  bool,
  defineCommand,
  defineComponent,
  defineModule,
  defineUserMenu,
  describe,
  int,
  member,
  oneOf,
  perm,
  snowflake,
  str,
  type BaseCtx,
  type ComponentCtx,
} from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import { bankOpen } from '../bank/index.js';
import { memberProgression, myProgression, rankedCount } from '../progression/api.js';
import { rankView } from '../progression/view.js';
import {
  activeWarnCount,
  addRole,
  blockMember,
  certifyWeapon,
  memberBalance,
  memberLink,
  memberProfile,
  memberRoles,
  memberWeapons,
  myBalance,
  myLink,
  myMetrics,
  myProfile,
  myVods,
  removeRole,
  submitVod,
  unblockMember,
  upcomingEvents,
  vodForumChannel,
  warnThreshold,
  type MemberRoles,
  type MemberWeapon,
  type RoleAssignment,
  type VodSummary,
} from './api.js';
import {
  BLOCK_FIELDS,
  VOD_FIELDS,
  blockConfirmCopy,
  blockFormView,
  blockedView,
  lockedWeaponView,
  meEventsView,
  meProfileView,
  meVodsView,
  memberCardView,
  notMemberView,
  parseCertValue,
  rolesView,
  selfCertifyView,
  unblockConfirmCopy,
  unblockedView,
  vodDoneView,
  vodFormView,
  vodWrongPlaceView,
  weaponsView,
} from './view.js';

const MEMBER = member();
/** Who may change site roles and block (as the role and block routes check it). */
const MANAGE = perm('roles.manage');
/** Who may certify a member's weapons. */
const CERTIFY = perm('users.weapons.certify');
/** `/member`: the card, for whoever may manage roles or certify weapons (the old `view` and `weapons certify`). */
const CARD = perm('roles.manage', 'users.weapons.certify');

/** Whether the member can use a module: switched on and visible to them. */
function canUseModule(ctx: BaseCtx, key: string): boolean {
  const module = ctx.caps.module(key);
  return module !== undefined && module.enabled && module.accessible !== false;
}

/**
 * Officers never certify their own weapons; the server owner and platform admins may (the
 * backend applies the same rule).
 */
function certifiesSelf(ctx: BaseCtx, userId: number): boolean {
  const user = ctx.caps.doc.user;
  return userId === ctx.caps.userId && !user?.is_owner && !user?.is_platform_admin;
}

function textField(ctx: ComponentCtx, id: string): string {
  try {
    return ctx.fields?.getTextInputValue(id)?.trim() ?? '';
  } catch {
    return '';
  }
}

// ── /me ─────────────────────────────────────────────────────────────────────

async function meMessage(ctx: BaseCtx): Promise<UiMessage> {
  const bank = canUseModule(ctx, 'bank');
  const events = canUseModule(ctx, 'events');
  const progression = canUseModule(ctx, 'progression');
  const warns = ctx.caps.has('warns.view') && canUseModule(ctx, 'warns');
  const [profile, link, balance, season, metrics, warnCount] = await Promise.all([
    myProfile(ctx.api).catch(() => null),
    myLink(ctx.api).catch(() => null),
    bank ? myBalance(ctx.api).catch(() => null) : null,
    progression ? myProgression(ctx.api).catch(() => null) : null,
    events ? myMetrics(ctx.api).catch(() => null) : null,
    warns ? activeWarnCount(ctx.api, ctx.caps.userId).catch(() => null) : null,
  ]);
  return meProfileView(ctx.ui, {
    displayName: ctx.user.displayName,
    profile,
    link,
    balance,
    season,
    metrics,
    warns: warnCount,
    buttons: {
      bank: bank ? bankOpen.encode({}) : null,
      xp: progression ? meXp.encode({}) : null,
      events: events ? meEvents.encode({}) : null,
      vod: events ? meVod.encode({}) : null,
    },
  });
}

/** "📈 XP" on the `/me` panel: the member's rank, as `/rank` shows it. */
export const meXp = defineComponent({
  id: 'me:xp',
  module: 'progression',
  kind: 'button',
  params: {},
  access: MEMBER,
  ackMode: 'reply',
  run: async (ctx) => {
    const [view, total] = await Promise.all([myProgression(ctx.api), rankedCount(ctx.api)]);
    return rankView(ctx.ui, { discordId: ctx.user.id, view, total });
  },
});

/** "🗓️ Events" on the `/me` panel. */
export const meEvents = defineComponent({
  id: 'me:events',
  module: 'events',
  kind: 'button',
  params: {},
  access: MEMBER,
  ackMode: 'reply',
  run: async (ctx) => {
    const [metrics, upcoming] = await Promise.all([myMetrics(ctx.api).catch(() => null), upcomingEvents(ctx.api).catch(() => null)]);
    return meEventsView(ctx.ui, { metrics, upcoming });
  },
});

/** "🎬 VOD" on the `/me` panel: the member's VODs with "Submit a VOD". */
export const meVod = defineComponent({
  id: 'me:vod',
  module: 'events',
  kind: 'button',
  params: {},
  access: MEMBER,
  ackMode: 'reply',
  run: async (ctx) => {
    const data = await myVods(ctx.api);
    const vods: VodSummary[] = Array.isArray(data) ? data : (data.items ?? []);
    return meVodsView(ctx.ui, vods, meVodSubmit.encode({}));
  },
});

/** The member's own post in a forum, where a VOD can be submitted; `null` anywhere else. */
function ownPost(ctx: BaseCtx): { id: string; parentId: string; ownerId: string } | null {
  const channel = ctx.channel;
  if (!channel?.isThread || !channel.parentId || channel.ownerId !== ctx.user.id) return null;
  return { id: channel.id, parentId: channel.parentId, ownerId: channel.ownerId };
}

/**
 * "➕ Submit a VOD": the form, in the member's own post of the VOD forum (the backend ties a VOD
 * to that post); anywhere else, where to go.
 */
export const meVodSubmit = defineComponent({
  id: 'me:vod-submit',
  module: 'events',
  kind: 'button',
  params: {},
  access: MEMBER,
  ackMode: 'modal',
  run: async (ctx) => {
    if (!ownPost(ctx)) return vodWrongPlaceView(ctx.ui, await vodForumChannel(ctx.api));
    await ctx.showModal(vodFormView(ctx.ui, meVodForm.encode({})));
  },
});

export const meVodForm = defineComponent({
  id: 'me:vod-form',
  module: 'events',
  kind: 'modal',
  params: {},
  access: MEMBER,
  ackMode: 'reply',
  run: async (ctx) => {
    const post = ownPost(ctx);
    if (!post) return vodWrongPlaceView(ctx.ui, await vodForumChannel(ctx.api));
    const url = textField(ctx, VOD_FIELDS.url);
    await submitVod(ctx.api, {
      url,
      discord_thread_id: post.id,
      // The reply is private, so there is no public message to point at.
      discord_message_id: '',
      forum_channel_id: post.parentId,
      thread_owner_discord_id: post.ownerId,
    });
    return vodDoneView(ctx.ui, url);
  },
});

// ── /member: messages ───────────────────────────────────────────────────────

async function memberCardMessage(ctx: BaseCtx, userId: number, discordId: string): Promise<UiMessage> {
  const canWarns = ctx.caps.has('warns.view');
  const [profile, link, season, warns, threshold, balance, canManage, canCertify] = await Promise.all([
    memberProfile(ctx.api, userId),
    memberLink(ctx.api, userId).catch(() => null),
    ctx.caps.hasAny(['progression.adjust', 'warns.view']) ? memberProgression(ctx.api, userId).catch(() => null) : null,
    canWarns ? activeWarnCount(ctx.api, userId).catch(() => null) : null,
    canWarns ? warnThreshold(ctx.api) : null,
    ctx.caps.has('bank.view_others') ? memberBalance(ctx.api, userId).catch(() => null) : null,
    ctx.can(MANAGE),
    ctx.can(CERTIFY),
  ]);
  const ids = { user: userId, discord: discordId };
  return memberCardView(ctx.ui, {
    discordId,
    userId,
    profile,
    link,
    season,
    warns: warns === null ? null : { active: warns, threshold },
    balance,
    rolesId: canManage ? usersRolesOpen.encode(ids) : null,
    weaponsId: canCertify ? usersWeaponsOpen.encode(ids) : null,
    blockId: canManage ? usersBlock.encode(ids) : null,
    unblockId: canManage ? usersUnblock.encode(ids) : null,
  });
}

async function rolesMessage(
  ctx: BaseCtx,
  userId: number,
  discordId: string,
  roles?: MemberRoles,
  changed?: { added: string[]; removed: string[] },
): Promise<UiMessage> {
  return rolesView(ctx.ui, {
    discordId,
    roles: roles ?? (await memberRoles(ctx.api, userId)),
    customId: usersRolesPick.encode({ user: userId, discord: discordId, mode: 'set' }),
    changed,
  });
}

async function weaponsMessage(
  ctx: BaseCtx,
  userId: number,
  discordId: string,
  picked: string | null,
  done?: { weapon: string; certified: boolean },
  list?: MemberWeapon[],
): Promise<UiMessage> {
  if (certifiesSelf(ctx, userId)) return selfCertifyView(ctx.ui);
  const ids = { user: userId, discord: discordId };
  return weaponsView(ctx.ui, {
    discordId,
    userId,
    weapons: list ?? (await memberWeapons(ctx.api, userId)),
    picked,
    pickId: usersWeaponPick.encode(ids),
    certId: (weapon, certified) => usersWeaponSet.encode({ ...ids, certified, weapon }),
    done,
  });
}

type RolesMode = 'set' | 'add' | 'remove';

/**
 * Applies a role pick: the roles to add and remove, one request each, then the new state. The
 * select sets them all; `add` and `remove` are the modes of selects posted by the old
 * `/member roles add|remove`.
 */
async function applyRoles(ctx: BaseCtx, userId: number, mode: RolesMode, values: readonly string[]) {
  const current = await memberRoles(ctx.api, userId);
  const assignable = current.roles.filter((r) => r.assignable);
  const selected = new Set(values);
  const toAdd: RoleAssignment[] = mode === 'remove' ? [] : assignable.filter((r) => !r.held && selected.has(r.role_id));
  const toRemove: RoleAssignment[] =
    mode === 'add' ? [] : assignable.filter((r) => r.held && (mode === 'remove' ? selected.has(r.role_id) : !selected.has(r.role_id)));
  let latest: MemberRoles | null = current;
  for (const role of toAdd) latest = await addRole(ctx.api, userId, role.role_id);
  for (const role of toRemove) latest = await removeRole(ctx.api, userId, role.role_id);
  return {
    roles: latest ?? (await memberRoles(ctx.api, userId)),
    changed: { added: toAdd.map((r) => r.role_name), removed: toRemove.map((r) => r.role_name) },
  };
}

// ── /member: components ─────────────────────────────────────────────────────

const IDS = { user: int(), discord: snowflake() };

/** "🧑 Card" after an unblock: the member card again. */
export const usersCard = defineComponent({
  id: 'member:card',
  module: 'users',
  kind: 'button',
  params: IDS,
  access: CARD,
  ackMode: 'update',
  run: async (ctx, { user, discord }) => memberCardMessage(ctx, user, discord),
});

/** "🎭 Roles" on the member card: one multi-select of the site's roles. */
export const usersRolesOpen = defineComponent({
  id: 'member:roles',
  module: 'users',
  kind: 'button',
  params: IDS,
  access: MANAGE,
  ackMode: 'reply',
  run: async (ctx, { user, discord }) => rolesMessage(ctx, user, discord),
});

/** The role select: checking adds, unchecking removes; the message says what changed. */
export const usersRolesPick = defineComponent({
  id: 'member:roles-pick',
  module: 'users',
  kind: 'select',
  params: { ...IDS, mode: oneOf(['set', 'add', 'remove'] as const) },
  access: MANAGE,
  ackMode: 'update',
  run: async (ctx, { user, discord, mode }) => {
    const { roles, changed } = await applyRoles(ctx, user, mode, ctx.values);
    return rolesMessage(ctx, user, discord, roles, changed);
  },
});

/** "🗡️ Weapons" on the member card. */
export const usersWeaponsOpen = defineComponent({
  id: 'member:weapons',
  module: 'users',
  kind: 'button',
  params: IDS,
  access: CERTIFY,
  ackMode: 'reply',
  run: async (ctx, { user, discord }) => weaponsMessage(ctx, user, discord, null),
});

/** The weapon select. */
export const usersWeaponPick = defineComponent({
  id: 'member:weapon-pick',
  module: 'users',
  kind: 'select',
  params: IDS,
  access: CERTIFY,
  ackMode: 'update',
  run: async (ctx, { user, discord }) => weaponsMessage(ctx, user, discord, ctx.values[0] ?? null),
});

async function setCertification(ctx: BaseCtx, user: number, discord: string, weaponKey: string, certified: boolean): Promise<UiMessage> {
  if (certifiesSelf(ctx, user)) return selfCertifyView(ctx.ui);
  const before = await memberWeapons(ctx.api, user);
  const weapon = before.find((w) => w.weapon_key === weaponKey);
  const name = weapon?.weapon_name ?? weaponKey;
  if (weapon?.locked) return lockedWeaponView(ctx.ui, name);
  const after = await certifyWeapon(ctx.api, user, weaponKey, certified);
  return weaponsMessage(ctx, user, discord, weaponKey, { weapon: name, certified }, after);
}

/** "✅ Certified" and "✖ Not certified" under the picked weapon. */
export const usersWeaponSet = defineComponent({
  id: 'member:weapon-set',
  module: 'users',
  kind: 'button',
  params: { ...IDS, certified: bool(), weapon: str() },
  access: CERTIFY,
  ackMode: 'update',
  run: async (ctx, { user, discord, certified, weapon }) => setCertification(ctx, user, discord, weapon, certified),
});

/** The certification select of weapon views opened before the buttons. */
export const usersWeaponCert = defineComponent({
  id: 'member:weapon-cert',
  module: 'users',
  kind: 'select',
  params: IDS,
  access: CERTIFY,
  ackMode: 'update',
  run: async (ctx, { user, discord }) => {
    const choice = parseCertValue(ctx.values[0]);
    if (!choice) return weaponsMessage(ctx, user, discord, null);
    return setCertification(ctx, user, discord, choice.weaponKey, choice.certified);
  },
});

/** "🔒 Block" on the member card: the reason form; the confirmation follows it. */
export const usersBlock = defineComponent({
  id: 'member:block',
  module: 'users',
  kind: 'button',
  params: IDS,
  access: MANAGE,
  ackMode: 'modal',
  run: async (ctx, ids) => {
    await ctx.showModal(blockFormView(ctx.ui, usersBlockForm.encode(ids)));
  },
});

/** The block form. The prompt names the Discord user only: nothing is read or written before the click. */
export const usersBlockForm = defineComponent({
  id: 'member:block-form',
  module: 'users',
  kind: 'modal',
  params: IDS,
  access: MANAGE,
  ackMode: 'reply',
  confirm: { render: (ctx, { discord }) => blockConfirmCopy(ctx.t, discord) },
  run: async (ctx, { user, discord }) => {
    await blockMember(ctx.api, user, textField(ctx, BLOCK_FIELDS.reason) || null);
    return blockedView(ctx.ui, discord, usersUnblock.encode({ user, discord }));
  },
});

/** "🔓 Unblock" on the card of a blocked member, and "↩ Undo" after a block. */
export const usersUnblock = defineComponent({
  id: 'member:unblock',
  module: 'users',
  kind: 'button',
  params: IDS,
  access: MANAGE,
  ackMode: 'reply',
  confirm: { render: (ctx, { discord }) => unblockConfirmCopy(ctx.t, discord) },
  run: async (ctx, { user, discord }) => {
    await unblockMember(ctx.api, user);
    return unblockedView(ctx.ui, discord, usersCard.encode({ user, discord }));
  },
});

// ── Commands ────────────────────────────────────────────────────────────────

/** `/me`: the private panel; Bank, XP, Events and VOD are its buttons. */
export const meCommand = defineCommand({
  name: 'me',
  module: 'users',
  description: 'users.me.description',
  access: MEMBER,
  run: async (ctx) => meMessage(ctx),
});

/** `/member user`: the member card; roles, weapons and block are its buttons. */
export const memberCommand = defineCommand({
  name: 'member',
  module: 'users',
  description: 'users.member.description',
  access: CARD,
  options: (b) => b.addUserOption((o) => describe(o.setName('user').setRequired(true), 'users.member.options.user')),
  run: async (ctx) => {
    const options = ctx.options!;
    const target = options.getUser('user', true);
    const userId = await resolveInternalUserId(ctx.api, target, options.getMember('user') !== null && !target.bot);
    if (userId === null) return notMemberView(ctx.ui, target.id);
    return memberCardMessage(ctx, userId, target.id);
  },
});

/**
 * Apps → Member (Italian "Membro") on a member: the same card as `/member`. The registered
 * English name stays "Profile", the backend catalogue's key, until the catalogue renames it.
 */
export const memberMenu = defineUserMenu({
  name: 'Profile',
  nameKey: 'users.menu.name',
  module: 'users',
  access: MANAGE,
  run: async (ctx) => {
    const target = ctx.targetUser!;
    const userId = await resolveInternalUserId(ctx.api, target, ctx.targetMember !== null && !target.bot);
    if (userId === null) return notMemberView(ctx.ui, target.id);
    return memberCardMessage(ctx, userId, target.id);
  },
});

export const usersModule = defineModule({
  key: 'users',
  commands: [meCommand, memberCommand, memberMenu],
  components: [
    meXp,
    meEvents,
    meVod,
    meVodSubmit,
    meVodForm,
    usersCard,
    usersRolesOpen,
    usersRolesPick,
    usersWeaponsOpen,
    usersWeaponPick,
    usersWeaponSet,
    usersWeaponCert,
    usersBlock,
    usersBlockForm,
    usersUnblock,
  ],
});
