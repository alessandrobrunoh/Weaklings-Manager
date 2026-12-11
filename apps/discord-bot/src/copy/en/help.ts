/** Copy of `/help`. */
export const help = {
  command: {
    description: 'Show the commands you can use in this server',
  },
  area: 'Commands',
  title: 'What you can do here',
  introRole: 'Commands your **{role}** role can use',
  intro: 'Only the commands you can use',
  empty: 'No command is available to you here yet.',
  membersGroup: 'Members',
  officerGroup: 'With permissions',
  hidden: {
    one: '1 command is hidden because it needs permissions you do not have.',
    other: '{count} commands are hidden because they need permissions you do not have.',
  },
  detailsPlaceholder: 'Command details…',
  menuUser: 'from the Apps menu on a member',
  menuMessage: 'from the Apps menu on a message',
  detailFooter: 'You only see the parts you can use.',
} as const;
