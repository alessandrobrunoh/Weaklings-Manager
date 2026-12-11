/** Copy of the audit module: `/audit`, its area select, pager and search form. */
export const audit = {
  command: {
    description: 'The latest actions recorded in the audit log',
  },
  area: 'Audit log',
  areas: {
    all: 'All',
    roles: 'Roles',
    settings: 'Settings',
  },
  recent: {
    title: 'Latest actions',
    searching: '🔎 Actions containing “{search}”',
    entity: '{type} #{id}',
    user: 'user #{id}',
    areaPlaceholder: 'Choose an area…',
    searchButton: 'Search',
    emptyTitle: 'No actions recorded yet',
    emptyAreaTitle: 'No actions in {area}',
    emptySearchTitle: 'No action with “{search}”',
    emptyBody: 'The website records here what officers and the bot change.',
    button: 'Audit log',
  },
  search: {
    formTitle: 'Search the audit log',
    label: 'Text in the action',
    placeholder: 'e.g. WITHDRAW',
  },
} as const;
