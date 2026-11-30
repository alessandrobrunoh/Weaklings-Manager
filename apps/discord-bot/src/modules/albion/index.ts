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
  myLink,
  registerByIgn,
  searchAlbion,
  unlinkMember,
  unlinkSelf,
  type AlbionLinkStatus,
} from './api.js';
import {
  ambiguousView,
  linkedView,
  noPlayerView,
  notFoundView,
  notMemberView,
  nothingToUnlinkView,
  playerView,
  rosterView,
  takenView,
  unlinkedView,
} from './view.js';

const MEMBER = member();
/** Linking or unlinking someone else's character (as the backend's admin routes check it). */
const MANAGE_LINKS = perm('roles.manage');
/** Who sees the intel button on a player lookup. */
const INTEL = perm('intel.report.view');
/** Longest roster search kept in the page buttons' custom id. */
const SEARCH_MAX = 40;

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
}

/** The linked view of a fresh link, with the guild and alliance Albion reports (best effort). */
async function linkedMessage(ctx: BaseCtx, status: AlbionLinkStatus, fallbackName: string, forDiscordId: string | null, already = false): Promise<UiMessage> {
  const player = status.albion_player_id ? await albionPlayer(ctx.api, status.albion_player_id).catch(() => null) : null;
  return linkedView(ctx.ui, {
    name: status.albion_player_name ?? player?.name ?? fallbackName,
    guild: player?.guildName ?? null,
    alliance: player?.allianceName ?? null,
    forDiscordId,
    already,
  });
}

/** Turns the backend's refusals of a link into the matching notice. */
function linkRefusal(ctx: BaseCtx, error: unknown, name: string): UiMessage {
  if (error instanceof ApiError) {
    if (error.status === 404) return notFoundView(ctx.ui, name);
    if (error.status === 409) return takenView(ctx.ui);
  }
  throw error;
}

/**
 * The player an option names: the id an autocomplete pick sends, or a typed name matched
 * exactly (accents and case ignored). Several exact matches prefer the one in the guild.
 */
async function pickPlayer(ctx: BaseCtx, raw: string): Promise<{ id: string; name: string } | 'none' | 'ambiguous'> {
  if (ALBION_ID.test(raw)) return { id: raw, name: raw };
  const result = await searchAlbion(ctx.api, raw);
  const exact = result.players.filter((p) => fold(p.name) === fold(raw));
  if (exact.length === 0) return 'none';
  if (exact.length === 1) return exact[0];
  const inGuild = exact.filter((p) => p.in_guild);
  return inGuild.length === 1 ? inGuild[0] : 'ambiguous';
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
  });
}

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

export const albionCommand = defineCommand({
  name: 'albion',
  module: 'albion_link',
  description: 'albion.command.description',
  subcommands: {
    register: {
      description: 'albion.register.description',
      access: MEMBER,
      options: (b) =>
        b.addStringOption((o) =>
          describe(o.setName('ign').setRequired(true).setMinLength(2).setMaxLength(32), 'albion.register.options.ign'),
        ),
      run: async (ctx) => {
        const ign = ctx.options!.getString('ign', true).trim();
        // Safe to repeat: an existing link (also one made on the home guild) is shown as it is.
        const existing = await myLink(ctx.api).catch(() => null);
        if (existing?.linked) return linkedMessage(ctx, existing, ign, null, true);
        try {
          return await linkedMessage(ctx, await registerByIgn(ctx.api, ign), ign, null);
        } catch (error) {
          // Two or more players share the exact name: the backend answers 400.
          if (error instanceof ApiError && error.status === 400) return ambiguousView(ctx.ui, ign);
          return linkRefusal(ctx, error, ign);
        }
      },
    },
    link: {
      description: 'albion.link.description',
      access: MEMBER,
      options: (b) =>
        b
          .addStringOption((o) =>
            describe(o.setName('player').setRequired(true).setMinLength(2).setMaxLength(32).setAutocomplete(true), 'albion.link.options.player'),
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
        const raw = options.getString('player', true).trim();
        const other = options.getUser('user');
        const forOther = other !== null && other.id !== ctx.user.id;
        // Linking someone else is for officers, refused before anything is read or written.
        if (forOther) await ctx.require(MANAGE_LINKS);

        const picked = await pickPlayer(ctx, raw);
        if (picked === 'none') return notFoundView(ctx.ui, raw);
        if (picked === 'ambiguous') return ambiguousView(ctx.ui, raw);
        try {
          if (forOther) {
            const userId = await resolveInternalUserId(ctx.api, other, options.getMember('user') !== null);
            if (userId === null) return notMemberView(ctx.ui, other.id);
            return await linkedMessage(ctx, await linkMember(ctx.api, userId, picked.id, picked.name), picked.name, other.id);
          }
          return await linkedMessage(ctx, await linkSelf(ctx.api, picked.id, picked.name), picked.name, null);
        } catch (error) {
          return linkRefusal(ctx, error, picked.name);
        }
      },
    },
    unlink: {
      description: 'albion.unlink.description',
      access: MEMBER,
      options: (b) => b.addUserOption((o) => describe(o.setName('user'), 'albion.unlink.options.user')),
      run: async (ctx) => {
        const options = ctx.options!;
        const other = options.getUser('user');
        if (other && other.id !== ctx.user.id) {
          await ctx.require(MANAGE_LINKS);
          const userId = await resolveInternalUserId(ctx.api, other, options.getMember('user') !== null);
          if (userId === null) return notMemberView(ctx.ui, other.id);
          await unlinkMember(ctx.api, userId);
          return unlinkedView(ctx.ui, other.id);
        }
        try {
          await unlinkSelf(ctx.api);
        } catch (error) {
          if (error instanceof ApiError && error.status === 404) return nothingToUnlinkView(ctx.ui);
          throw error;
        }
        return unlinkedView(ctx.ui, null);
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
        const [player, intel] = await Promise.all([
          albionPlayer(ctx.api, search.players[0].id).catch(() => null),
          ctx.can(INTEL),
        ]);
        return playerView(ctx.ui, { search, player, intelPath: intel ? '/intel/players' : null });
      },
    },
    roster: {
      description: 'albion.roster.description',
      access: MEMBER,
      options: (b) =>
        b.addStringOption((o) => describe(o.setName('search').setMaxLength(SEARCH_MAX), 'albion.roster.options.search')),
      // Albion names have no `:` or `%`; dropping them keeps the page buttons' custom id short.
      run: async (ctx) =>
        rosterMessage(ctx, 1, (ctx.options!.getString('search') ?? '').replace(/[:%]/g, '').trim().slice(0, SEARCH_MAX)),
    },
  },
});

export const albionModule = defineModule({
  key: 'albion_link',
  commands: [albionCommand],
  components: [albionRosterPage],
});
