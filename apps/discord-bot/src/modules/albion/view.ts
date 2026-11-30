import type { Kit, UiMessage } from '../../ui/index.js';
import type { AlbionPlayer, AlbionSearchResult, RosterMember } from './api.js';

/** Fame in a short form: `48,2 M`, `12.1 k`. */
export function fame(ui: Kit, value: number | null | undefined): string {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${ui.num(n / 1e9, 1)} B`;
  if (abs >= 1e6) return `${ui.num(n / 1e6, 1)} M`;
  if (abs >= 1e3) return `${ui.num(n / 1e3, 1)} k`;
  return ui.num(n, 0);
}

export interface LinkedInput {
  name: string;
  guild?: string | null;
  alliance?: string | null;
  /** The member it was linked to, when an officer linked someone else. */
  forDiscordId?: string | null;
  /** The member was already linked: nothing changed. */
  already?: boolean;
}

/** The one result of `/albion register` and `/albion link`. */
export function linkedView(ui: Kit, input: LinkedInput): UiMessage {
  const { t } = ui;
  const facts = [`**${ui.plain(input.name, 40)}**`];
  facts.push(input.guild ? t('albion.linked.guild', { guild: ui.plain(input.guild, 40) }) : t('albion.linked.noGuild'));
  if (input.alliance) facts.push(t('albion.linked.alliance', { alliance: ui.plain(input.alliance, 20) }));
  const lines = [facts.join(' · ')];
  if (input.already) lines.push(t('albion.linked.already'));
  else lines.push(t(input.forDiscordId ? 'albion.linked.bodyFor' : 'albion.linked.body'));
  return ui.notice('success', {
    title: input.forDiscordId
      ? t('albion.linked.titleFor', { user: ui.mention.user(input.forDiscordId) })
      : t('albion.linked.title'),
    body: lines.join('\n'),
  });
}

export function notFoundView(ui: Kit, name: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('albion.errors.notFoundTitle', { name: ui.plain(name, 40) }),
    body: ui.t('albion.errors.notFoundBody'),
  });
}

export function ambiguousView(ui: Kit, name: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('albion.errors.ambiguousTitle', { name: ui.plain(name, 40) }),
    body: ui.t('albion.errors.ambiguousBody'),
  });
}

export function takenView(ui: Kit): UiMessage {
  return ui.notice('warning', { title: ui.t('albion.errors.takenTitle'), body: ui.t('albion.errors.takenBody') });
}

export function notMemberView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('albion.errors.notMemberTitle', { user: ui.mention.user(discordId) }),
    body: ui.t('albion.errors.notMemberBody'),
  });
}

export function unlinkedView(ui: Kit, forDiscordId: string | null): UiMessage {
  return ui.notice('success', {
    title: forDiscordId
      ? ui.t('albion.unlinked.titleFor', { user: ui.mention.user(forDiscordId) })
      : ui.t('albion.unlinked.title'),
    body: ui.t('albion.unlinked.body'),
  });
}

export function nothingToUnlinkView(ui: Kit): UiMessage {
  return ui.notice('info', { title: ui.t('albion.unlinked.noneTitle'), body: ui.t('albion.unlinked.noneBody') });
}

export interface PlayerInput {
  search: AlbionSearchResult;
  /** The first match's full profile, when Albion sent it. */
  player: AlbionPlayer | null;
  /** App path of the intel page; `null` hides the button (no `intel.report.view`). */
  intelPath: string | null;
}

/** `/albion player`: the first match, its fame, and the other names found. */
export function playerView(ui: Kit, input: PlayerInput): UiMessage {
  const { t } = ui;
  const [first, ...rest] = input.search.players;
  const player = input.player;
  const guild = player?.guildName ?? first.guild_name ?? null;
  const alliance = player?.allianceName ?? null;
  const head = [guild ? t('albion.lookup.guild', { guild: ui.plain(guild, 40) }) : t('albion.lookup.noGuild')];
  if (alliance) head.push(t('albion.lookup.alliance', { alliance: ui.plain(alliance, 20) }));
  const lines = [head.join(' · ')];
  if (player) {
    const ratio = player.deathFame > 0 ? ui.num(player.killFame / player.deathFame) : '—';
    lines.push(t('albion.lookup.fame', { kill: fame(ui, player.killFame), death: fame(ui, player.deathFame), ratio }));
    lines.push(
      t('albion.lookup.pve', {
        pve: fame(ui, player.pveFame),
        gathering: fame(ui, player.gatheringFame),
        crafting: fame(ui, player.craftingFame),
      }),
    );
  } else {
    lines.push(t('albion.lookup.statsMissing'));
  }
  const footer: string[] = [];
  if (rest.length > 0) footer.push(t('albion.lookup.others', { names: rest.slice(0, 5).map((p) => ui.plain(p.name, 30)).join(', ') }));
  if (input.search.partial) footer.push(t('albion.lookup.partial'));

  return ui.card({
    tone: 'brand',
    title: ui.plain(player?.name ?? first.name, 40),
    body: lines.join('\n'),
    actions: input.intelPath ? [ui.row(ui.openOnSite(input.intelPath, t('albion.lookup.intel')))] : [],
    footer: footer.length > 0 ? footer.join(' · ') : undefined,
  });
}

export function noPlayerView(ui: Kit, name: string): UiMessage {
  return ui.notice('info', {
    title: ui.t('albion.lookup.noneTitle', { name: ui.plain(name, 40) }),
    body: ui.t('albion.lookup.noneBody'),
  });
}

export interface RosterInput {
  members: readonly RosterMember[];
  total: number;
  page: number;
  pages: number;
  search: string;
  pageId: (page: number) => string;
}

/** `/albion roster`: one page of the in-game guild, with the shared page buttons. */
export function rosterView(ui: Kit, input: RosterInput): UiMessage {
  const { t } = ui;
  if (input.members.length === 0 && input.page <= 1) {
    return ui.notice('info', { title: t('albion.rosterView.emptyTitle'), body: t('albion.rosterView.emptyBody'), icon: false });
  }
  const guild = input.members.find((m) => m.guild_name)?.guild_name ?? t('albion.rosterView.guildFallback');
  const title = input.search
    ? t.plural('albion.rosterView.titleSearch', input.total, { search: ui.plain(input.search, 40) })
    : t.plural('albion.rosterView.title', input.total, { guild: ui.plain(guild, 40) });
  const lines = input.members.map((m) =>
    typeof m.kill_fame === 'number' && m.kill_fame > 0
      ? t('albion.rosterView.line', { name: ui.plain(m.name, 30), fame: fame(ui, m.kill_fame) })
      : t('albion.rosterView.lineNoFame', { name: ui.plain(m.name, 30) }),
  );
  const actions = input.pages > 1 ? [ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId })] : [];
  return ui.card({
    tone: 'brand',
    title,
    body: lines.join('\n'),
    blocks: actions.length > 0 ? [ui.separator()] : [],
    actions,
  });
}
