/** Copy of the battles module: `/battle [id]`, the list, the battle report and its buttons. */
export const battles = {
  command: {
    description: 'Recent guild battles, or the report of one',
    options: {
      id: 'Battle to open: pick it or type its id (empty: the list)',
    },
  },
  list: {
    area: 'Battles',
    title: '⚔️ Recent battles',
    row: '{icon} **#{id}** · {date}',
    statsOurs: '⚔️ {kills} · 💀 {deaths} · 👥 {players}',
    statsTotal: '⚔️ {kills} · 👥 {players}',
    open: 'Open',
    filter: {
      placeholder: 'Filter…',
      all: 'All',
      victory: 'Victories',
      defeat: 'Defeats',
    },
    emptyTitle: '⚔️ No battles yet',
    emptyBody: 'They show up here once the website has synced them.',
    emptyFilteredTitle: '⚔️ No battles with this filter',
    emptyFilteredBody: 'Pick another filter to see the rest.',
  },
  scout: {
    doneTitle: {
      one: '✅ Battle #{id} · {count} comp',
      other: '✅ Battle #{id} · {count} comps',
    },
    created: '🆕 **{name}** · {guild} · {category} · 👥 {players}',
    merged: '🔗 **{name}** · {guild} · {category} · merged into a scout',
    linked: '♻️ **{name}** · already scouted',
    open: 'Open a comp…',
    noneTitle: '🤝 Nothing to scout',
    noneBody: 'Every guild in battle #{id} was on our side.',
    missingTitle: '⏳ Battle #{id} not stored yet',
    missingBody: 'Try again in a few minutes.',
    retry: '🔁 Try again',
  },
  area: 'Battle',
  outcome: {
    victory: 'Victory',
    defeat: 'Defeat',
    draw: 'Draw',
    unknown: 'Outcome unknown',
  },
  count: {
    players: { one: '👥 **{count}** player', other: '👥 **{count}** players' },
    guilds: { one: '🛡️ **{count}** guild', other: '🛡️ **{count}** guilds' },
  },
  report: {
    when: '🕒 {date}',
    duration: '⏱️ {duration}',
    event: '🗓️ **{title}**',
    ours: '⚔️ Fame **{fame}** · 💀 Deaths **{deaths}**',
    totals: '⚔️ Fame **{fame}** · kills **{kills}**',
    site: '📊 Details',
  },
  pick: {
    choice: '{icon} #{id} · {date} · {players} players',
  },
} as const;
