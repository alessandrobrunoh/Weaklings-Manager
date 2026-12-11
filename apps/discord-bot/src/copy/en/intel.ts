/** Copy of the intel module: `/intel [user]`, its period select and the scouted comp card. */
export const intel = {
  command: {
    description: 'Guild intel report, or one member’s',
    options: {
      user: 'Member to look up (empty: the guild report)',
    },
  },
  period: '🕒 {from} – {to}',
  periods: {
    placeholder: 'Period…',
    days: { one: '{count} day', other: '{count} days' },
  },
  record: '⚔️ Fights **{fights}** · 🏆 **{wins}** · 💀 **{losses}** · **{rate}%**',
  report: {
    title: '📊 Guild report',
    combat: '🎯 K/D **{kd}** · fame **{fame}** · 📈 IP **{ours}** vs **{theirs}**',
    extra: '💀 Deaths {deaths} · 💰 lost {silver} · 🔥 {streak} in a row',
    threats: '**⚠️ Top threats**',
    threat: '**{name}** ({guild}) · {wins}–{losses} · last {date}',
    noThreats: 'No scouted opponent in this period.',
    best: '🏆 Best fight {date} against {opponent} · {kills}–{deaths}',
    bestUnknown: '🏆 Best fight {date} · {kills}–{deaths}',
    openThreat: 'Open a threat…',
    emptyTitle: {
      one: '📊 No fights in the last day',
      other: '📊 No fights in the last {count} days',
    },
  },
  player: {
    title: '📊 {name}',
    combat: '🎯 K/D **{kd}** · kills {kills} · deaths {deaths} · fame **{fame}**',
    activity: '✅ Signups {signed} · attendance {fill}% · 💰 lost {silver} · 🔥 {streak} in a row',
    recent: '**Recent fights**',
    fight: '{icon} {date} · {opponent} · {kills}–{deaths}',
    unknownOpponent: 'unknown',
    noFights: 'No fights in this period.',
    unlinked: '⚠️ No character linked: fights are not counted',
    notMemberTitle: '⚠️ {user} is not in this server',
    button: 'Profile',
  },
  scout: {
    title: '🕵️ {name}',
    guild: '🛡️ {guild} · {category}',
    alliance: '🛡️ {guild} ({alliance}) · {category}',
    stats: '👥 **{players}** players · 📈 IP **{ip}** · ⚔️ seen in **{battles}** battles',
    roles: '**Roles** {roles}',
    weapons: '**Weapons** {weapons}',
    record: '🏆 Our record against it **{wins}**–**{losses}**',
    counter: '💡 Suggested counter **{name}**',
    seen: 'Last seen {date}',
    button: 'Scout page',
  },
} as const;
