import type {
  APIActionRowComponent,
  APIButtonComponent,
  APIComponentInContainer,
  APIComponentInMessageActionRow,
  APIModalInteractionResponseCallbackData,
} from 'discord.js';
import type { Kit, UiMessage } from '../../ui/index.js';
import type { AlbionPlayer, AlbionPlayerSummary, RosterMember } from './api.js';

type ActionRow = APIActionRowComponent<APIComponentInMessageActionRow>;

/**
 * The applications module's "Open a ticket" button. Its legacy id is kept working for posted
 * panels, so a button here reaches it without importing the module.
 */
export const TICKET_BUTTON_ID = 'ticket:create';

/** Fame in a short form: `48,2 M`, `12.1 k`. */
export function fame(ui: Kit, value: number | null | undefined): string {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${ui.num(n / 1e9, 1)} B`;
  if (abs >= 1e6) return `${ui.num(n / 1e6, 1)} M`;
  if (abs >= 1e3) return `${ui.num(n / 1e3, 1)} k`;
  return ui.num(n, 0);
}

/** `🧑 **RekAO** · 🛡️ Iron Wolves · 🤝 IRON` */
function characterLine(ui: Kit, input: { name: string; guild?: string | null; alliance?: string | null }): string {
  const { t } = ui;
  const facts = [t('albion.character', { name: ui.plain(input.name, 40) })];
  facts.push(input.guild ? t('albion.guild', { guild: ui.plain(input.guild, 40) }) : t('albion.noGuild'));
  if (input.alliance) facts.push(t('albion.alliance', { alliance: ui.plain(input.alliance, 20) }));
  return facts.join(' · ');
}

export interface LinkedInput {
  name: string;
  guild?: string | null;
  alliance?: string | null;
  /**
   * `new`: just linked; `already`: the same character was linked, nothing written;
   * `current`: `/albion link` without a character, showing the link as it is.
   */
  state: 'new' | 'already' | 'current';
  /** The member it is about, when an officer acts on someone else. */
  forDiscordId?: string | null;
  /** That member's local id, for the member card link. */
  forUserId?: number | null;
  /** Custom id of "🔁 Change character"; `null` hides it. */
  changeId: string | null;
  /** Custom id of "✖ Unlink"; `null` hides it. */
  unlinkId: string | null;
}

/** A linked character: the confirmation of a link and the `/albion link` panel. */
export function linkedView(ui: Kit, input: LinkedInput): UiMessage {
  const { t } = ui;
  const user = input.forDiscordId ? ui.mention.user(input.forDiscordId) : null;
  const lines = [characterLine(ui, input)];
  let title: string;
  const buttons: APIButtonComponent[] = [];
  if (input.state === 'new') {
    title = user ? t('albion.linked.titleFor', { user }) : t('albion.linked.title');
    lines.push(t(user ? 'albion.linked.bodyFor' : 'albion.linked.body'));
    if (user) {
      if (input.forUserId) buttons.push(ui.openOnSite(`/users/${input.forUserId}`, t('albion.buttons.member')));
    } else {
      buttons.push(ui.openOnSite('/events', t('albion.buttons.events')));
      if (input.unlinkId) buttons.push(ui.button({ label: t('albion.buttons.unlink'), customId: input.unlinkId, tone: 'danger' }));
    }
  } else {
    if (input.state === 'already') {
      title = t('albion.linked.titleAlready');
      lines.push(`-# ${t('albion.linked.already')}`);
    } else {
      title = user ? t('albion.linked.titleCurrentFor', { user }) : t('albion.linked.titleCurrent');
    }
    if (input.changeId) buttons.push(ui.button({ label: t('albion.buttons.change'), customId: input.changeId }));
    if (input.unlinkId) buttons.push(ui.button({ label: t('albion.buttons.unlink'), customId: input.unlinkId, tone: 'danger' }));
  }
  return ui.card({
    tone: 'success',
    area: t('albion.area'),
    compact: true,
    title,
    body: lines.join('\n'),
    actions: buttons.length > 0 ? [ui.row(...buttons)] : [],
  });
}

/** `/albion link` with nothing linked: the first button links one. */
export function notLinkedView(ui: Kit, input: { forDiscordId: string | null; linkId: string }): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'brand',
    area: t('albion.area'),
    compact: true,
    title: input.forDiscordId
      ? t('albion.notLinked.titleFor', { user: ui.mention.user(input.forDiscordId) })
      : t('albion.notLinked.title'),
    body: input.forDiscordId ? undefined : t('albion.notLinked.body'),
    actions: [ui.row(ui.button({ label: t('albion.buttons.link'), customId: input.linkId, tone: 'primary' }))],
  });
}

/** Characters to pick from; same-name characters always say their guild (or "no guild"). */
function characterOptions(ui: Kit, players: readonly AlbionPlayerSummary[], sameName: boolean) {
  const guildOf = (p: AlbionPlayerSummary): string | null =>
    p.guild_name ? ui.truncate(p.guild_name, 40) : sameName ? ui.t('albion.noGuild') : null;
  return ui.capOptions(players).shown.map((p) => ({
    label: [ui.truncate(p.name, 40), guildOf(p)].filter(Boolean).join(' · '),
    // The name rides along: the link request needs it, and Albion ids never contain `:`.
    value: `${p.id}:${p.name}`.slice(0, 100),
  }));
}

/** No character with that exact name: similar names in a select, or a new search. */
export function notFoundView(
  ui: Kit,
  input: { name: string; suggestions: readonly AlbionPlayerSummary[]; pickId: string | null; retryId: string | null },
): UiMessage {
  const { t } = ui;
  const actions: ActionRow[] = [];
  const suggest = input.pickId && input.suggestions.length > 0;
  if (suggest) {
    actions.push(
      ui.selectRow({ customId: input.pickId!, placeholder: t('albion.errors.pickPlaceholder'), options: characterOptions(ui, input.suggestions, false) }),
    );
  }
  if (input.retryId) actions.push(ui.row(ui.button({ label: t('albion.buttons.retry'), customId: input.retryId })));
  return ui.card({
    tone: 'warning',
    area: t('albion.area'),
    compact: true,
    title: t('albion.errors.notFoundTitle', { name: ui.plain(input.name, 40) }),
    body: t(suggest ? 'albion.errors.notFoundSuggest' : 'albion.errors.notFoundBody'),
    actions,
  });
}

/** Several characters share the exact name: pick one. */
export function ambiguousView(ui: Kit, input: { name: string; players: readonly AlbionPlayerSummary[]; pickId: string }): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'warning',
    area: t('albion.area'),
    compact: true,
    title: t('albion.errors.ambiguousTitle', { name: ui.plain(input.name, 40) }),
    body: t('albion.errors.ambiguousBody'),
    actions:
      input.players.length > 0
        ? [ui.selectRow({ customId: input.pickId, placeholder: t('albion.errors.pickPlaceholder'), options: characterOptions(ui, input.players, true) })]
        : [],
  });
}

/** The character belongs to another account: ask an officer in a ticket. */
export function takenView(ui: Kit): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'warning',
    area: t('albion.area'),
    compact: true,
    title: t('albion.errors.takenTitle'),
    body: t('albion.errors.takenBody'),
    actions: [ui.row(ui.button({ label: t('albion.buttons.ticket'), customId: TICKET_BUTTON_ID }))],
  });
}

export function notMemberView(ui: Kit, discordId: string): UiMessage {
  return ui.notice('warning', {
    title: ui.t('albion.errors.notMemberTitle', { user: ui.mention.user(discordId) }),
    body: ui.t('albion.errors.notMemberBody'),
  });
}

/** Unlinked, with "🔗 Link a character" right away. */
export function unlinkedView(ui: Kit, input: { forDiscordId: string | null; linkId: string }): UiMessage {
  const { t } = ui;
  return ui.card({
    tone: 'success',
    area: t('albion.area'),
    compact: true,
    title: input.forDiscordId
      ? t('albion.unlinked.titleFor', { user: ui.mention.user(input.forDiscordId) })
      : t('albion.unlinked.title'),
    actions: [ui.row(ui.button({ label: t('albion.buttons.link'), customId: input.linkId, tone: 'primary' }))],
  });
}

export function nothingToUnlinkView(ui: Kit): UiMessage {
  return ui.notice('info', { title: ui.t('albion.unlinked.noneTitle'), body: ui.t('albion.unlinked.noneBody') });
}

/** Field ids of the Albion forms. */
export const FORM_FIELDS = { name: 'name', search: 'search' } as const;

/** "🔗 Link a character", "🔁 Change character" and "🔁 Search another name". */
export function linkFormView(ui: Kit, customId: string): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(customId, t('albion.form.title'), [
    ui.textField({ customId: FORM_FIELDS.name, label: t('albion.form.name'), placeholder: t('albion.form.namePlaceholder'), minLength: 2, maxLength: 32 }),
  ]);
}

/** "🔁 New search" on the roster. */
export function rosterSearchFormView(ui: Kit, customId: string): APIModalInteractionResponseCallbackData {
  const { t } = ui;
  return ui.modal(customId, t('albion.form.searchTitle'), [
    ui.textField({ customId: FORM_FIELDS.search, label: t('albion.form.search'), maxLength: 40 }),
  ]);
}

export interface PlayerInput {
  /** The player shown: a search hit or a roster member. */
  first: Pick<AlbionPlayerSummary, 'id' | 'name' | 'guild_name'>;
  /** The other search hits, offered in a select. */
  others: readonly AlbionPlayerSummary[];
  /** The full profile, when Albion sent it. */
  player: AlbionPlayer | null;
  /** Albion's own search was down and only the guild roster answered. */
  partial?: boolean;
  /** App path of the intel page; `null` hides the button (no `intel.report.view`). */
  intelPath: string | null;
  /** Custom id of the "Other results…" select. */
  pickId: string | null;
}

/** `/albion player`: guild and alliance as the key fact, fame, and the other hits in a select. */
export function playerView(ui: Kit, input: PlayerInput): UiMessage {
  const { t } = ui;
  const player = input.player;
  const guild = player?.guildName ?? input.first.guild_name ?? null;
  const alliance = player?.allianceName ?? null;
  const head = guild ? [t('albion.guild', { guild: ui.plain(guild, 40) })] : [t('albion.lookup.noGuild')];
  if (guild && alliance) head.push(t('albion.alliance', { alliance: ui.plain(alliance, 20) }));
  const lines = [`### ${head.join(' · ')}`];
  const small: string[] = [];
  if (player) {
    const ratio = player.deathFame > 0 ? ui.num(player.killFame / player.deathFame) : '—';
    lines.push(t('albion.lookup.fame', { kill: fame(ui, player.killFame), death: fame(ui, player.deathFame), ratio }));
    small.push(
      t('albion.lookup.pve', {
        pve: fame(ui, player.pveFame),
        gathering: fame(ui, player.gatheringFame),
        crafting: fame(ui, player.craftingFame),
      }),
    );
  } else {
    small.push(t('albion.lookup.statsMissing'));
  }
  if (input.partial) small.push(t('albion.lookup.partial'));
  const footer = small.join(' · ');
  lines.push(`-# ${footer.charAt(0).toUpperCase()}${footer.slice(1)}`);

  const blocks: APIComponentInContainer[] = [];
  const actions: ActionRow[] = [];
  if (input.intelPath) {
    blocks.push(ui.separator());
    actions.push(ui.row(ui.openOnSite(input.intelPath, t('albion.lookup.intel'))));
  }
  if (input.pickId && input.others.length > 0) {
    actions.push(
      ui.selectRow({
        customId: input.pickId,
        placeholder: t('albion.lookup.others'),
        options: ui.capOptions(input.others).shown.map((p) => ({
          label: ui.truncate(p.name, 80),
          value: p.id,
          description: p.guild_name ? ui.truncate(p.guild_name, 90) : undefined,
        })),
      }),
    );
  }
  return ui.card({
    tone: 'brand',
    area: t('albion.area'),
    title: t('albion.lookup.title', { name: ui.plain(player?.name ?? input.first.name, 40) }),
    titleLevel: 2,
    body: lines.join('\n'),
    blocks,
    actions,
  });
}

export function noPlayerView(ui: Kit, name: string): UiMessage {
  return ui.card({
    tone: 'info',
    area: ui.t('albion.area'),
    compact: true,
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
  /** Custom id of the "Open a member…" select. */
  openId: string;
  /** Custom id of "🔁 New search". */
  searchId: string;
}

/** `/albion roster`: one page of the in-game guild, a member select and the page buttons. */
export function rosterView(ui: Kit, input: RosterInput): UiMessage {
  const { t } = ui;
  if (input.members.length === 0 && input.page <= 1) {
    return ui.card({
      tone: 'info',
      area: t('albion.rosterView.area'),
      compact: true,
      title: t('albion.rosterView.emptyTitle'),
      body: t('albion.rosterView.emptyBody'),
      actions: [ui.row(ui.button({ label: t('albion.rosterView.newSearch'), customId: input.searchId }))],
    });
  }
  const guild = input.members.find((m) => m.guild_name)?.guild_name ?? t('albion.rosterView.guildFallback');
  const count = input.search
    ? t.plural('albion.rosterView.countSearch', input.total, { search: ui.plain(input.search, 40) })
    : t.plural('albion.rosterView.count', input.total);
  const lines = input.members.map((m) =>
    typeof m.kill_fame === 'number' && m.kill_fame > 0
      ? t('albion.rosterView.line', { name: ui.plain(m.name, 30), fame: fame(ui, m.kill_fame) })
      : t('albion.rosterView.lineNoFame', { name: ui.plain(m.name, 30) }),
  );
  const actions: ActionRow[] = [
    ui.selectRow({
      customId: input.openId,
      placeholder: t('albion.rosterView.open'),
      options: ui.capOptions(input.members).shown.map((m) => ({ label: ui.truncate(m.name, 80), value: `${m.id}:${m.name}`.slice(0, 100) })),
    }),
  ];
  if (input.pages > 1) actions.push(ui.paginator({ page: input.page, pages: input.pages, customId: input.pageId }));
  return ui.card({
    tone: 'brand',
    area: t('albion.rosterView.area'),
    title: t('albion.rosterView.title', { guild: ui.plain(guild, 40) }),
    titleLevel: 2,
    body: `### ${count}`,
    blocks: [ui.separator(), ui.text(lines.join('\n')), ui.separator()],
    actions,
  });
}
