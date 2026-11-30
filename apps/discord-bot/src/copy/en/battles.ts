/** Copy of the battles module: `/battle list|view|scout`, the battle report and its buttons. */
export const battles = {
  command: {
    description: 'Guild battles',
  },
  list: {
    description: 'Recent guild battles',
    options: {
      page: 'Page to show (default: 1)',
    },
    title: 'Recent battles',
    row: '{icon} **#{id}** · {date}',
    open: 'Open',
    emptyTitle: 'No battles yet',
    emptyBody: 'Battles with the guild show up here once the website syncs them.',
  },
  view: {
    description: 'Show the report of a battle',
    options: {
      id: 'Battle id, from /battle list or the website',
    },
  },
  scout: {
    description: 'Scout the enemy comps of a battle into Intel',
    options: {
      id: 'Battle id, from /battle list or the website',
    },
    doneTitle: {
      one: 'Battle #{id}: {count} comp scouted',
      other: 'Battle #{id}: {count} comps scouted',
    },
    line: '**{name}** · {guild} · {category} · {players}',
    created: 'new scout',
    merged: 'merged into an existing scout',
    linked: 'already scouted',
    noneTitle: 'Nothing to scout in battle #{id}',
    noneBody: 'Every guild in it fights on our side.',
    missingTitle: 'Battle #{id} is not stored yet',
    missingBody: 'Intel scouts the battles the website has already synced. Try again in a few minutes.',
  },
  area: 'Battle',
  outcome: {
    victory: 'Victory',
    defeat: 'Defeat',
    draw: 'Draw',
    unknown: 'Outcome unknown',
  },
  count: {
    kills: { one: '{count} kill', other: '{count} kills' },
    deaths: { one: '{count} death', other: '{count} deaths' },
    players: { one: '{count} player', other: '{count} players' },
    guilds: { one: '{count} guild', other: '{count} guilds' },
  },
  report: {
    title: '{outcome} · {date}',
    duration: 'Lasted {duration}',
    ours: 'Kill fame **{fame}** · deaths **{deaths}**',
    totals: 'Total kill fame **{fame}** · kills **{kills}**',
    best: 'best player **{name}**',
    event: 'Event **{title}**',
    site: 'Details on the website',
    scout: 'Scout in Intel',
    footer: 'Battle #{id}',
  },
} as const;
