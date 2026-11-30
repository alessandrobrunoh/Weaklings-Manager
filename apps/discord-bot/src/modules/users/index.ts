import type { SlashCommandSubcommandBuilder } from 'discord.js';
import { resolveInternalUserId } from '../../api/resolve-user.js';
import {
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
  type BaseCtx,
  type CommandCtx,
} from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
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
  unblockMember,
  upcomingEvents,
  warnThreshold,
  type MemberRoles,
  type RoleAssignment,
  type VodSummary,
} from './api.js';
import {
  blockConfirmCopy,
  blockedView,
  lockedWeaponView,
  meBalanceView,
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
  weaponsView,
  type RolesMode,
} from './view.js';

const MEMBER = member();
/** Who may see member cards, change site roles and block (as `GET api/users/{id}` and the role routes check it). */
const MANAGE = perm('roles.manage');
/** Who may certify a member's weapons. */
const CERTIFY = perm('users.weapons.certify');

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

/** The member a `user:` option names, as a local user id; `null` for someone outside the server. */
async function optionTarget(ctx: CommandCtx, name = 'user'): Promise<{ discordId: string; userId: number | null }> {
  const options = ctx.options!;
  const target = options.getUser(name, true);
  const isMember = options.getMember(name) !== null && !target.bot;
  return { discordId: target.id, userId: await resolveInternalUserId(ctx.api, target, isMember) };
}

// ── Messages ────────────────────────────────────────────────────────────────

async function memberCardMessage(ctx: BaseCtx, userId: number, discordId: string): Promise<UiMessage> {
  const canWarns = ctx.caps.has('warns.view');
  const [profile, link, season, warns, threshold, balance, canCertify] = await Promise.all([
    memberProfile(ctx.api, userId),
    memberLink(ctx.api, userId).catch(() => null),
    ctx.caps.hasAny(['progression.adjust', 'warns.view']) ? memberProgression(ctx.api, userId).catch(() => null) : null,
    canWarns ? activeWarnCount(ctx.api, userId).catch(() => null) : null,
    canWarns ? warnThreshold(ctx.api) : null,
    ctx.caps.has('bank.view_others') ? memberBalance(ctx.api, userId).catch(() => null) : null,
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
    rolesId: usersRolesOpen.encode(ids),
    weaponsId: canCertify ? usersWeaponsOpen.encode(ids) : null,
    blockId: usersBlock.encode(ids),
    unblockId: usersUnblock.encode(ids),
    warnHint: canWarns && canUseModule(ctx, 'warns'),
  });
}

async function rolesMessage(
  ctx: BaseCtx,
  userId: number,
  discordId: string,
  mode: RolesMode,
  roles?: MemberRoles,
  changed?: { added: string[]; removed: string[] },
): Promise<UiMessage> {
  return rolesView(ctx.ui, {
    discordId,
    roles: roles ?? (await memberRoles(ctx.api, userId)),
    mode,
    customId: usersRolesPick.encode({ user: userId, discord: discordId, mode }),
    changed,
  });
}

async function weaponsMessage(
  ctx: BaseCtx,
  userId: number,
  discordId: string,
  picked: string | null,
  done?: { weapon: string; certified: boolean },
  list?: Awaited<ReturnType<typeof memberWeapons>>,
): Promise<UiMessage> {
  if (certifiesSelf(ctx, userId)) return selfCertifyView(ctx.ui);
  const ids = { user: userId, discord: discordId };
  return weaponsView(ctx.ui, {
    discordId,
    userId,
    weapons: list ?? (await memberWeapons(ctx.api, userId)),
    picked,
    pickId: usersWeaponPick.encode(ids),
    certId: usersWeaponCert.encode(ids),
    done,
  });
}

/** Applies a role pick: the roles to add and remove, one request each, then the new state. */
async function applyRoles(ctx: BaseCtx, userId: number, mode: RolesMode, values: readonly string[]) {
  const current = await memberRoles(ctx.api, userId);
  const assignable = current.roles.filter((r) => r.assignable);
  const selected = new Set(values);
  let toAdd: RoleAssignment[];
  let toRemove: RoleAssignment[];
  if (mode === 'add') {
    toAdd = assignable.filter((r) => !r.held && selected.has(r.role_id));
    toRemove = [];
  } else if (mode === 'remove') {
    toAdd = [];
    toRemove = assignable.filter((r) => r.held && selected.has(r.role_id));
  } else {
    toAdd = assignable.filter((r) => !r.held && selected.has(r.role_id));
    toRemove = assignable.filter((r) => r.held && !selected.has(r.role_id));
  }
  let latest: MemberRoles | null = current;
  for (const role of toAdd) latest = await addRole(ctx.api, userId, role.role_id);
  for (const role of toRemove) latest = await removeRole(ctx.api, userId, role.role_id);
  return {
    roles: latest ?? (await memberRoles(ctx.api, userId)),
    changed: { added: toAdd.map((r) => r.role_name), removed: toRemove.map((r) => r.role_name) },
  };
}

// ── Components ──────────────────────────────────────────────────────────────

const IDS = { user: int(), discord: snowflake() };

/** "Roles" on the member card: the multi-select of the site's roles. */
export const usersRolesOpen = defineComponent({
  id: 'member:roles',
  module: 'users',
  kind: 'button',
  params: IDS,
  access: MANAGE,
  ackMode: 'reply',
  run: async (ctx, { user, discord }) => rolesMessage(ctx, user, discord, 'set'),
});

/** The role select: add one, remove one, or set them all (from the card). */
export const usersRolesPick = defineComponent({
  id: 'member:roles-pick',
  module: 'users',
  kind: 'select',
  params: { ...IDS, mode: oneOf(['set', 'add', 'remove'] as const) },
  access: MANAGE,
  ackMode: 'update',
  run: async (ctx, { user, discord, mode }) => {
    const { roles, changed } = await applyRoles(ctx, user, mode, ctx.values);
    return rolesMessage(ctx, user, discord, mode, roles, changed);
  },
});

/** "Weapons" on the member card. */
export const usersWeaponsOpen = defineComponent({
  id: 'member:weapons',
  module: 'users',
  kind: 'button',
  params: IDS,
  access: CERTIFY,
  ackMode: 'reply',
  run: async (ctx, { user, discord }) => weaponsMessage(ctx, user, discord, null),
});

/** First step: the weapon. */
export const usersWeaponPick = defineComponent({
  id: 'member:weapon-pick',
  module: 'users',
  kind: 'select',
  params: IDS,
  access: CERTIFY,
  ackMode: 'update',
  run: async (ctx, { user, discord }) => weaponsMessage(ctx, user, discord, ctx.values[0] ?? null),
});

/** Second step: certified or not. */
export const usersWeaponCert = defineComponent({
  id: 'member:weapon-cert',
  module: 'users',
  kind: 'select',
  params: IDS,
  access: CERTIFY,
  ackMode: 'update',
  run: async (ctx, { user, discord }) => {
    if (certifiesSelf(ctx, user)) return selfCertifyView(ctx.ui);
    const choice = parseCertValue(ctx.values[0]);
    if (!choice) return weaponsMessage(ctx, user, discord, null);
    const before = await memberWeapons(ctx.api, user);
    const weapon = before.find((w) => w.weapon_key === choice.weaponKey);
    const name = weapon?.weapon_name ?? choice.weaponKey;
    if (weapon?.locked) return lockedWeaponView(ctx.ui, name);
    const after = await certifyWeapon(ctx.api, user, choice.weaponKey, choice.certified);
    return weaponsMessage(ctx, user, discord, choice.weaponKey, { weapon: name, certified: choice.certified }, after);
  },
});

/** "Block" on the member card. */
export const usersBlock = defineComponent({
  id: 'member:block',
  module: 'users',
  kind: 'button',
  params: IDS,
  access: MANAGE,
  ackMode: 'reply',
  confirm: { render: (ctx, { discord }) => blockConfirmCopy(ctx.t, discord) },
  run: async (ctx, { user, discord }) => {
    await blockMember(ctx.api, user, null);
    return blockedView(ctx.ui, discord);
  },
});

/** "Unblock" on the card of a blocked member. */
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
    return unblockedView(ctx.ui, discord);
  },
});

// ── Commands ────────────────────────────────────────────────────────────────

const userOption = (b: SlashCommandSubcommandBuilder) =>
  b.addUserOption((o) => describe(o.setName('user').setRequired(true), 'users.member.options.user'));

export const meCommand = defineCommand({
  name: 'me',
  module: 'users',
  description: 'users.me.description',
  subcommands: {
    profile: {
      description: 'users.me.profile.description',
      access: MEMBER,
      run: async (ctx) => {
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
        const quick: string[] = [];
        if (bank) quick.push('/bank withdraw');
        if (events) quick.push('/event list');
        if (progression) quick.push('/me rank');
        return meProfileView(ctx.ui, {
          displayName: ctx.user.displayName,
          profile,
          link,
          balance,
          season,
          metrics,
          warns: warnCount,
          quick,
          links: { bank, events },
        });
      },
    },
    balance: {
      description: 'users.me.balance.description',
      access: MEMBER,
      run: async (ctx) => meBalanceView(ctx.ui, await myBalance(ctx.api)),
    },
    rank: {
      description: 'users.me.rank.description',
      access: MEMBER,
      run: async (ctx) => {
        const [view, total] = await Promise.all([myProgression(ctx.api), rankedCount(ctx.api)]);
        return rankView(ctx.ui, { discordId: ctx.user.id, view, total });
      },
    },
    events: {
      description: 'users.me.events.description',
      access: MEMBER,
      run: async (ctx) => {
        const [metrics, upcoming] = await Promise.all([
          myMetrics(ctx.api).catch(() => null),
          upcomingEvents(ctx.api).catch(() => null),
        ]);
        return meEventsView(ctx.ui, { metrics, upcoming });
      },
    },
    vod: {
      description: 'users.me.vod.description',
      access: MEMBER,
      run: async (ctx) => {
        const data = await myVods(ctx.api);
        const vods: VodSummary[] = Array.isArray(data) ? data : (data.items ?? []);
        return meVodsView(ctx.ui, vods);
      },
    },
  },
});

export const memberCommand = defineCommand({
  name: 'member',
  module: 'users',
  description: 'users.member.description',
  groups: {
    roles: 'users.member.roles.group',
    weapons: 'users.member.weapons.group',
  },
  subcommands: {
    view: {
      description: 'users.member.view.description',
      access: MANAGE,
      options: userOption,
      run: async (ctx) => {
        const { discordId, userId } = await optionTarget(ctx);
        if (userId === null) return notMemberView(ctx.ui, discordId);
        return memberCardMessage(ctx, userId, discordId);
      },
    },
    'roles add': {
      description: 'users.member.roles.add.description',
      access: MANAGE,
      options: userOption,
      run: async (ctx) => {
        const { discordId, userId } = await optionTarget(ctx);
        if (userId === null) return notMemberView(ctx.ui, discordId);
        return rolesMessage(ctx, userId, discordId, 'add');
      },
    },
    'roles remove': {
      description: 'users.member.roles.remove.description',
      access: MANAGE,
      options: userOption,
      run: async (ctx) => {
        const { discordId, userId } = await optionTarget(ctx);
        if (userId === null) return notMemberView(ctx.ui, discordId);
        return rolesMessage(ctx, userId, discordId, 'remove');
      },
    },
    block: {
      description: 'users.member.block.description',
      access: MANAGE,
      options: (b) =>
        userOption(b).addStringOption((o) => describe(o.setName('reason').setMaxLength(500), 'users.member.options.reason')),
      // The prompt names the Discord user only: nothing is read or written before the click.
      confirm: { render: (ctx) => blockConfirmCopy(ctx.t, ctx.options!.getUser('user', true).id) },
      run: async (ctx) => {
        const { discordId, userId } = await optionTarget(ctx);
        if (userId === null) return notMemberView(ctx.ui, discordId);
        await blockMember(ctx.api, userId, ctx.options!.getString('reason')?.trim() || null);
        return blockedView(ctx.ui, discordId);
      },
    },
    unblock: {
      description: 'users.member.unblock.description',
      access: MANAGE,
      options: userOption,
      confirm: { render: (ctx) => unblockConfirmCopy(ctx.t, ctx.options!.getUser('user', true).id) },
      run: async (ctx) => {
        const { discordId, userId } = await optionTarget(ctx);
        if (userId === null) return notMemberView(ctx.ui, discordId);
        await unblockMember(ctx.api, userId);
        return unblockedView(ctx.ui, discordId);
      },
    },
    'weapons certify': {
      description: 'users.member.weapons.certify.description',
      access: CERTIFY,
      options: userOption,
      run: async (ctx) => {
        const { discordId, userId } = await optionTarget(ctx);
        if (userId === null) return notMemberView(ctx.ui, discordId);
        return weaponsMessage(ctx, userId, discordId, null);
      },
    },
  },
});

/** Apps → Profile on a member: the same card as `/member view`. */
export const profileMenu = defineUserMenu({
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
  commands: [meCommand, memberCommand, profileMenu],
  components: [usersRolesOpen, usersRolesPick, usersWeaponsOpen, usersWeaponPick, usersWeaponCert, usersBlock, usersUnblock],
});
