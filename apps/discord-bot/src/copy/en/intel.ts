/** Copy of the intel module: `/intel report` and `/intel player`. */
export const intel = {
  command: {
    description: 'Guild intel',
  },
  period: '{from} – {to}',
  record: 'Fights **{fights}** · won **{wins}**, lost **{losses}** · win rate **{rate}%**',
  combat: 'Kills **{kills}** · deaths **{deaths}** · K/D **{kd}** · kill fame **{fame}**',
  report: {
    description: 'Summary of the guild report for the last 30 days',
    title: 'Guild report',
    power: 'Average IP **{ours}** against **{theirs}** · silver lost **{silver}** · win streak **{streak}**',
    threats: '**Top threats**',
    threat: '**{name}** ({guild}) · {wins}–{losses} · last seen {date}',
    noThreats: 'No scouted opponent in this period.',
    best: 'Best fight {date} against {opponent} · {kills}–{deaths}',
    bestUnknown: 'Best fight {date} · {kills}–{deaths}',
    emptyTitle: 'No fights in the last 30 days',
    emptyBody: 'The report fills in as the website syncs battles.',
    button: 'Open the report',
  },
  player: {
    description: "A member's combat record for the last 30 days",
    options: {
      user: 'Member to look up',
    },
    activity: 'Events signed **{signed}** · fill rate **{fill}%** · silver lost **{silver}** · win streak **{streak}**',
    recent: '**Recent fights**',
    fight: '{icon} {date} · {opponent} · {kills}–{deaths}',
    unknownOpponent: 'unknown opponent',
    noFights: 'No fights in this period.',
    unlinked: 'No Albion character linked: fights cannot be counted for this member.',
    notMemberTitle: '{user} is not in this server',
    notMemberBody: 'Intel covers the members of this server.',
    button: 'Open the profile',
  },
} as const;
