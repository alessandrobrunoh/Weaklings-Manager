/** Copy of the Albion module: `/albion register|link|unlink|player|roster`. */
export const albion = {
  command: {
    description: 'Your Albion Online character, player lookup and guild roster',
  },
  register: {
    description: 'Link your character by its in-game name',
    options: {
      ign: 'Your character name, exactly as in game',
    },
  },
  link: {
    description: 'Link a character picked from the search',
    options: {
      player: 'Start typing the character name',
      user: 'Link it to another member (officers)',
    },
  },
  unlink: {
    description: 'Unlink your character',
    options: {
      user: "Unlink another member's character (officers)",
    },
  },
  player: {
    description: 'Look up an Albion Online player',
    options: {
      name: 'Player name',
    },
  },
  roster: {
    description: "Browse the in-game guild's roster",
    options: {
      search: 'Filter by name',
    },
  },
  linked: {
    title: 'Character linked',
    titleFor: 'Character linked to {user}',
    guild: 'guild {guild}',
    alliance: 'alliance {alliance}',
    noGuild: 'no guild',
    body: 'You can now sign up for events.',
    bodyFor: 'They can now sign up for events.',
    already: 'It was already linked: nothing changed.',
  },
  errors: {
    notFoundTitle: 'No character called “{name}”',
    notFoundBody: 'Check the spelling, or search it with `/albion link`.',
    ambiguousTitle: 'Several characters are called “{name}”',
    ambiguousBody: 'Use `/albion link` and pick yours from the list.',
    takenTitle: 'That character belongs to someone else',
    takenBody: 'It is linked to another account. An officer can move it with `/albion link user:`.',
    notMemberTitle: '{user} is not in this server',
    notMemberBody: 'You can only link members of this server.',
  },
  unlinked: {
    title: 'Character unlinked',
    titleFor: 'Character of {user} unlinked',
    body: 'Link another one with `/albion register` or `/albion link`.',
    noneTitle: 'No character linked',
    noneBody: 'There was nothing to unlink.',
  },
  lookup: {
    guild: 'Guild **{guild}**',
    alliance: 'alliance **{alliance}**',
    noGuild: 'No guild',
    fame: 'Kill fame **{kill}** · death fame **{death}** · ratio **{ratio}**',
    pve: 'PvE fame **{pve}** · gathering **{gathering}** · crafting **{crafting}**',
    others: 'Other matches: {names}',
    intel: 'Intel report',
    partial: 'The Albion search is not answering: only the guild roster was searched.',
    noneTitle: 'No player called “{name}”',
    noneBody: 'Albion found nobody with that name.',
    statsMissing: 'Albion did not send the statistics of this player.',
  },
  rosterView: {
    title: {
      one: 'Roster · {guild} · 1 member',
      other: 'Roster · {guild} · {count} members',
    },
    titleSearch: {
      one: 'Roster · “{search}” · 1 member',
      other: 'Roster · “{search}” · {count} members',
    },
    line: '**{name}** · {fame} kill fame',
    lineNoFame: '**{name}**',
    emptyTitle: 'Nobody found',
    emptyBody: 'No guild member matches that search.',
    guildFallback: 'guild',
  },
} as const;
