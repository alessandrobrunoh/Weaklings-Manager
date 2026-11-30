/** Copy of the progression module: `/xp adjust`, `/rank`, `/leaderboard`. */
export const progression = {
  xp: {
    description: 'Season XP of the members',
    adjust: {
      description: "Change a member's XP, level or multiplier",
      options: {
        user: 'The member',
        mode: 'What to change',
        value: 'XP to add (negative removes), XP or level to set, or the multiplier from 0 to 5',
        reason: 'Why (kept in the history)',
        days: 'For a multiplier: how many days it lasts (none: no end)',
      },
    },
    mode: {
      add: 'Add XP',
      set: 'Set XP',
      level: 'Set level',
      multiplier: 'Set multiplier',
    },
  },
  rank: {
    description: 'Season level and rank',
    options: {
      member: 'Another member (officers)',
    },
  },
  leaderboard: {
    description: 'The season leaderboard, with your position',
  },
  season: {
    area: 'Season {season}',
    areaNone: 'Season',
  },
  rankView: {
    title: '{user} · level {level}',
    xp: '{xp} / {next} XP',
    xpMax: '{xp} XP · top level',
    position: 'Position **#{rank}**',
    positionOf: 'Position **#{rank}** of {total}',
    multiplier: 'multiplier ×{multiplier}',
    toNext: '{xp} XP to level {level}',
    maxLevel: 'Top level reached',
    noSeasonTitle: 'No active season',
    noSeasonBody: 'When admins open a season, XP and levels show up here.',
  },
  board: {
    title: 'Leaderboard · Season {season}',
    titleNone: 'Leaderboard',
    line: '{place} **{name}** · level {level} · {xp} XP',
    you: 'You',
    youLine: '**{rank}. {you}** · level {level} · {xp} XP',
    emptyTitle: 'No XP yet',
    emptyBody: 'Nobody has earned XP this season so far.',
  },
  adjusted: {
    title: 'XP updated for {user}',
    add: '**{sign}{amount} XP**',
    set: 'XP set to **{amount}**',
    level: 'Level set to **{level}**',
    multiplier: 'Multiplier **×{multiplier}**',
    multiplierUntil: 'Multiplier **×{multiplier}** until {until}',
    reason: 'reason “{reason}”',
    now: 'now level {level} · {xp} XP',
  },
  invalid: {
    title: 'That value does not work',
    add: 'XP to add must be a whole number other than zero.',
    set: 'XP to set must be a whole number, zero or more.',
    level: 'The level must be a whole number, 1 or more.',
    multiplier: 'The multiplier goes from 0 to 5.',
    days: 'Days only apply to a multiplier.',
  },
  notMember: {
    title: '{user} is not in this server',
    body: 'Only members of this server have season XP.',
  },
} as const;
