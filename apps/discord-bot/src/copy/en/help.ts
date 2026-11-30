/** Copy of `/help`. */
export const help = {
  command: {
    description: 'Show the commands you can use in this server',
  },
  area: 'Commands',
  title: 'What you can do here',
  introRole: 'These are the commands your **{role}** role can use.',
  intro: 'These are the commands you can use in this server.',
  empty: 'No command is available to you here yet.',
  hidden: {
    one: '1 command is hidden because it needs permissions you do not have.',
    other: '{count} commands are hidden because they need permissions you do not have.',
  },
  legacy: 'Other commands are being updated: type / to see them all.',
  detailsPlaceholder: 'Command details…',
  detailTitle: '/{command}',
  detailFooter: 'You only see the parts you can use.',
} as const;
