/** Copy of the audit module: `/audit recent`. */
export const audit = {
  command: {
    description: 'Audit log',
  },
  recent: {
    description: 'The latest actions recorded in the audit log',
    options: {
      action: 'Only actions whose name contains this text, e.g. bank',
    },
    title: 'Latest actions',
    titleFiltered: 'Latest actions matching “{action}”',
    entity: '{type} #{id}',
    user: 'by user #{id}',
    emptyTitle: 'No actions recorded yet',
    emptyFilteredTitle: 'No action matches “{action}”',
    emptyBody: 'The website records here what officers and the bot change.',
    button: 'Open the audit log',
  },
} as const;
