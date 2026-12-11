import { resolveInternalUserId } from '../../api/resolve-user.js';
import {
  ApiError,
  defineCommand,
  defineComponent,
  defineModule,
  describe,
  int,
  member,
  perm,
  snowflake,
  str,
  type BaseCtx,
} from '../../framework/index.js';
import type { UiMessage } from '../../ui/index.js';
import {
  ALBION_ID,
  albionPlayer,
  guildRoster,
  linkMember,
  linkSelf,
  memberLink,
  myLink,
  searchAlbion,
  unlinkMember,
  unlinkSelf,
  type AlbionLinkStatus,
  type AlbionPlayerSummary,
} from './api.js';
import {
  FORM_FIELDS,
  ambiguousView,
  linkFormView,
  linkedView,
  noPlayerView,
  notFoundView,
  notLinkedView,
  notMemberView,
  nothingToUnlinkView,
  playerView,
  rosterSearchFormView,
  rosterView,
  takenView,
  unlinkedView,
  type LinkedInput,
} from './view.js';

const MEMBER = member();
/** Linking or unlinking someone else's character (as the backend's admin routes check it). */
const MANAGE_LINKS = perm('roles.manage');
/** Who sees the intel button on a player lookup. */
const INTEL = perm('intel.report.view');
/** Longest roster search kept in the page buttons' custom id. */
const SEARCH_MAX = 40;

/**
 * Whose link a button acts on: `{ user: 0, discord: '0' }` is the member clicking, anything else
 * another member (local id and Discord id), which needs `roles.manage`.
 */
interface Target {
  userId: number;
  discordId: string;
}
const SELF = { user: 0, discord: '0' } as const;
const TARGET_PARAMS = { user: int(), discord: snowflake() };

function targetParams(target: Target | null): { user: number; discord: string } {
  return target ? { user: target.userId, discord: target.discordId } : { ...SELF };
}

/** The target a button names, after the officer check when it is someone else. */
async function targetOf(ctx: BaseCtx, params: { user: number; discord: string }): Promise<Target | null> {
  if (params.user <= 0 || params.discord === '0') return null;
  await ctx.require(MANAGE_LINKS);
  return { userId: params.user, discordId: params.discord };
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

/** A select value `{id}:{name}` (Albion ids never contain `:`). */
function splitPick(value: string): { id: string; name: string } {
  const at = value.indexOf(':');
  return at < 0 ? { id: value, name: value } : { id: value.slice(0, at), name: value.slice(at + 1) || value.slice(0, at) };
}

/** The linked view of a link, with the guild and alliance Albion reports (best effort). */
async function linkedMessage(
  ctx: BaseCtx,
  status: AlbionLinkStatus,
  fallbackName: string,
  target: Target | null,
  state: LinkedInput['state'],
): Promise<UiMessage> {
  const player = status.albion_player_id ? await albionPlayer(ctx.api, status.albion_player_id).catch(() => null) : null;
  const ids = targetParams(target);
  return linkedView(ctx.ui, {
    name: status.albion_player_name ?? player?.name ?? fallbackName,
    guild: player?.guildName ?? null,
    alliance: player?.allianceName ?? null,
    state,
    forDiscordId: target?.discordId ?? null,
    forUserId: target?.userId ?? null,
    changeId: albionLinkStart.encode(ids),
    unlinkId: albionUnlink.encode(ids),
  });
}

/** Turns the backend's refusals of a link into the matching notice. */
function linkRefusal(ctx: BaseCtx, error: unknown, name: string): UiMessage {
  if (error instanceof ApiError) {
    if (error.status === 404) return notFoundView(ctx.ui, { name, suggestions: [], pickId: null, retryId: null });
    if (error.status === 409) return takenView(ctx.ui);
  }
  throw error;
}

type PlayerPick =
  | { kind: 'one'; player: { id: string; name: string } }
  | { kind: 'none'; suggestions: AlbionPlayerSummary[] }
  | { kind: 'ambiguous'; players: AlbionPlayerSummary[] };

/**
 * The player a name names: the id an autocomplete pick sends, or a typed name matched exactly
 * (accents and case ignored). Several exact matches prefer the one in the guild; no exact match
 * offers the similar names the search found.
 */
async function pickPlayer(ctx: BaseCtx, raw: string): Promise<PlayerPick> {
  if (ALBION_ID.test(raw)) {
    const player = await albionPlayer(ctx.api, raw).catch(() => null);
    return { kind: 'one', player: { id: raw, name: player?.name ?? raw } };
  }
  const result = await searchAlbion(ctx.api, raw);
  const exact = result.players.filter((p) => fold(p.name) === fold(raw));
  if (exact.length === 0) return { kind: 'none', suggestions: result.players };
  if (exact.length === 1) return { kind: 'one', player: exact[0] };
  const inGuild = exact.filter((p) => p.in_guild);
  return inGuild.length === 1 ? { kind: 'one', player: inGuild[0] } : { kind: 'ambiguous', players: exact };
}

/**
 * Links the character. For the member's own link an unchanged character writes nothing (so
 * repeating a link is safe); another member's link is moved by an officer.
 */
async function link(ctx: BaseCtx, picked: { id: string; name: string }, target: Target | null): Promise<UiMessage> {
  try {
    if (target) return await linkedMessage(ctx, await linkMember(ctx.api, target.userId, picked.id, picked.name), picked.name, target, 'new');
    const existing = await myLink(ctx.api).catch(() => null);
    if (existing?.linked && existing.albion_player_id === picked.id) return await linkedMessage(ctx, existing, picked.name, null, 'already');
    return await linkedMessage(ctx, await linkSelf(ctx.api, picked.id, picked.name), picked.name, null, 'new');
  } catch (error) {
    return linkRefusal(ctx, error, picked.name);
  }
}

/** A typed or picked name: link it, or offer the characters that could be meant. */
async function linkByName(ctx: BaseCtx, raw: string, target: Target | null): Promise<UiMessage> {
  const ids = targetParams(target);
  const picked = await pickPlayer(ctx, raw);
  if (picked.kind === 'none') {
    return notFoundView(ctx.ui, { name: raw, suggestions: picked.suggestions, pickId: albionPick.encode(ids), retryId: albionLinkStart.encode(ids) });
  }
  if (picked.kind === 'ambiguous') return ambiguousView(ctx.ui, { name: raw, players: picked.players, pickId: albionPick.encode(ids) });
  return link(ctx, picked.player, target);
}

/** `/albion link` without a character: the link as it is, with Change and Unlink, or Link. */
async function linkPanel(ctx: BaseCtx, target: Target | null): Promise<UiMessage> {
  const status = target ? await memberLink(ctx.api, target.userId) : await myLink(ctx.api);
  if (status.linked) return linkedMessage(ctx, status, status.albion_player_name ?? '', target, 'current');
  return notLinkedView(ctx.ui, { forDiscordId: target?.discordId ?? null, linkId: albionLinkStart.encode(targetParams(target)) });
}

async function unlink(ctx: BaseCtx, target: Target | null): Promise<UiMessage> {
  if (target) {
    await unlinkMember(ctx.api, target.userId);
  } else {
    try {
      await unlinkSelf(ctx.api);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return nothingToUnlinkView(ctx.ui);
      throw error;
    }
  }
  return unlinkedView(ctx.ui, { forDiscordId: target?.discordId ?? null, linkId: albionLinkStart.encode(targetParams(target)) });
}

async function rosterMessage(ctx: BaseCtx, page: number, search: string): Promise<UiMessage> {
  const current = Math.max(1, page);
  const roster = await guildRoster(ctx.api, current, search);
  return rosterView(ctx.ui, {
    members: roster.items,
    total: roster.total,
    page: current,
    pages: roster.pages,
    search,
    pageId: (p) => albionRosterPage.encode({ page: p, q: search }),
    openId: albionRosterOpen.encode({}),
    searchId: albionRosterSearch.encode({}),
  });
}

/** Albion names have no `:` or `%`; dropping them keeps the page buttons' custom id short. */
function cleanSearch(raw: string): string {
  return raw.replace(/[:%]/g, '').trim().slice(0, SEARCH_MAX);
}

async function playerMessage(
  ctx: BaseCtx,
  first: { id: string; name: string; guild_name?: string | null },
  others: readonly AlbionPlayerSummary[],
  partial: boolean,
  query: string | null,
): Promise<UiMessage> {
  const [player, intel] = await Promise.all([albionPlayer(ctx.api, first.id).catch(() => null), ctx.can(INTEL)]);
  return playerView(ctx.ui, {
    first,
    others,
    player,
    partial,
    intelPath: intel ? '/intel/players' : null,
    pickId: query ? albionPlayerPick.encode({ q: query }) : null,
  });
}

// ── Components ──────────────────────────────────────────────────────────────

/** Page buttons of `/albion roster`, carrying the search. */
export const albionRosterPage = defineComponent({
  id: 'albion:roster-page',
  module: 'albion_link',
  kind: 'button',
  params: { page: int(), q: str() },
  access: MEMBER,
  ackMode: 'update',
  run: async (ctx, { page, q }) => rosterMessage(ctx, page, q.slice(0, SEARCH_MAX)),
});

/** "Open a member…" on the roster: their player card. */
export const albionRosterOpen = defineComponent({
  id: 'albion:roster-open',
  module: 'albion_link',
  kind: 'select',
  params: {},
  access: MEMBER,
  ackMode: 'reply',
  run: async (ctx) => playerMessage(ctx, splitPick(ctx.values[0] ?? ''), [], false, null),
});

/** "🔁 New search" on the roster: the search form. */
export const albionRosterSearch = defineComponent({
  id: 'albion:roster-search',
  module: 'albion_link',
  kind: 'button',
  params: {},
  access: MEMBER,
  ackMode: 'modal',
  run: async (ctx) => {
    await ctx.showModal(rosterSearchFormView(ctx.ui, albionRosterForm.encode({})));
  },
});

/** The roster search form. */
export const albionRosterForm = defineComponent({
  id: 'albion:roster-form',
  module: 'albion_link',
  kind: 'modal',
  params: {},
  access: MEMBER,
  ackMode: 'reply',
  run: async (ctx) => rosterMessage(ctx, 1, cleanSearch(ctx.fields?.getTextInputValue(FORM_FIELDS.search) ?? '')),
});

/** "Other results…" under a player: shows the picked one in place. */
export const albionPlayerPick = defineComponent({
  id: 'albion:player-pick',
  module: 'albion_link',
  kind: 'select',
  params: { q: str() },
  access: MEMBER,
  ackMode: 'update',
  run: async (ctx, { q }) => {
    const id = ctx.values[0] ?? '';
    const search = await searchAlbion(ctx.api, q).catch(() => ({ players: [] as AlbionPlayerSummary[], guilds: [], partial: false }));
    const first = search.players.find((p) => p.id === id) ?? { id, name: id };
    return playerMessage(ctx, first, search.players.filter((p) => p.id !== id), Boolean(search.partial), q);
  },
});

/** "🔗 Link a character", "🔁 Change character", "🔁 Search another name": the name form. */
export const albionLinkStart = defineComponent({
  id: 'albion:link-start',
  module: 'albion_link',
  kind: 'button',
  params: TARGET_PARAMS,
  access: MEMBER,
  ackMode: 'modal',
  run: async (ctx, params) => {
    await targetOf(ctx, params);
    await ctx.showModal(linkFormView(ctx.ui, albionLinkForm.encode(params)));
  },
});

/** The name form: links the exact match, or offers the characters that could be meant. */
export const albionLinkForm = defineComponent({
  id: 'albion:link-form',
  module: 'albion_link',
  kind: 'modal',
  params: TARGET_PARAMS,
  access: MEMBER,
  ackMode: 'reply',
  run: async (ctx, params) => {
    const target = await targetOf(ctx, params);
    return linkByName(ctx, (ctx.fields?.getTextInputValue(FORM_FIELDS.name) ?? '').trim(), target);
  },
});

/** The character select of an ambiguous or unknown name. */
export const albionPick = defineComponent({
  id: 'albion:pick',
  module: 'albion_link',
  kind: 'select',
  params: TARGET_PARAMS,
  access: MEMBER,
  ackMode: 'reply',
  run: async (ctx, params) => {
    const target = await targetOf(ctx, params);
    return link(ctx, splitPick(ctx.values[0] ?? ''), target);
  },
});

/** "✖ Unlink". */
export const albionUnlink = defineComponent({
  id: 'albion:unlink',
  module: 'albion_link',
  kind: 'button',
  params: TARGET_PARAMS,
  access: MEMBER,
  ackMode: 'reply',
  run: async (ctx, params) => unlink(ctx, await targetOf(ctx, params)),
});

// ── Command ─────────────────────────────────────────────────────────────────

export const albionCommand = defineCommand({
  name: 'albion',
  module: 'albion_link',
  description: 'albion.command.description',
  subcommands: {
    link: {
      description: 'albion.link.description',
      access: MEMBER,
      options: (b) =>
        b
          .addStringOption((o) =>
            describe(o.setName('player').setMinLength(2).setMaxLength(32).setAutocomplete(true), 'albion.link.options.player'),
          )
          .addUserOption((o) => describe(o.setName('user'), 'albion.link.options.user')),
      autocomplete: async (ctx) => {
        const query = String(ctx.focused.value ?? '').trim();
        if (query.length < 2) return [];
        const result = await searchAlbion(ctx.api, query);
        return result.players.slice(0, 25).map((p) => ({
          name: `${p.name}${p.guild_name ? ` · ${p.guild_name}` : ''}`.slice(0, 100),
          value: p.id,
        }));
      },
      run: async (ctx) => {
        const options = ctx.options!;
        const raw = options.getString('player')?.trim() ?? '';
        const other = options.getUser('user');
        let target: Target | null = null;
        if (other !== null && other.id !== ctx.user.id) {
          // Someone else's link is for officers, refused before anything is read or written.
          await ctx.require(MANAGE_LINKS);
          const userId = await resolveInternalUserId(ctx.api, other, options.getMember('user') !== null);
          if (userId === null) return notMemberView(ctx.ui, other.id);
          target = { userId, discordId: other.id };
        }
        return raw ? linkByName(ctx, raw, target) : linkPanel(ctx, target);
      },
    },
    player: {
      description: 'albion.player.description',
      access: MEMBER,
      options: (b) =>
        b.addStringOption((o) =>
          describe(o.setName('name').setRequired(true).setMinLength(2).setMaxLength(32), 'albion.player.options.name'),
        ),
      run: async (ctx) => {
        const name = ctx.options!.getString('name', true).trim();
        const search = await searchAlbion(ctx.api, name);
        if (search.players.length === 0) return noPlayerView(ctx.ui, name);
        const [first, ...others] = search.players;
        return playerMessage(ctx, first, others, Boolean(search.partial), name);
      },
    },
    roster: {
      description: 'albion.roster.description',
      access: MEMBER,
      options: (b) =>
        b.addStringOption((o) => describe(o.setName('search').setMaxLength(SEARCH_MAX), 'albion.roster.options.search')),
      run: async (ctx) => rosterMessage(ctx, 1, cleanSearch(ctx.options!.getString('search') ?? '')),
    },
  },
});

export const albionModule = defineModule({
  key: 'albion_link',
  commands: [albionCommand],
  components: [
    albionRosterPage,
    albionRosterOpen,
    albionRosterSearch,
    albionRosterForm,
    albionPlayerPick,
    albionLinkStart,
    albionLinkForm,
    albionPick,
    albionUnlink,
  ],
});
