/**
 * Copy shared by every module: system notices, the confirm flow, pagination and module names.
 * English is the source; `copy/it/common.ts` must have the same keys and placeholders.
 */
export const common = {
  denied: {
    title: "You can't do this",
    permission: 'It needs the `{permission}` permission.',
    anyOf: 'It needs one of these permissions: {permissions}.',
    ownerOr: 'The author ({owner}) or someone with the `{permission}` permission can do it.',
    ownerOrUnknown: 'The author or someone with the `{permission}` permission can do it.',
    module: 'You need access to {module} first (`{permission}`).',
    moduleUnknown: 'You need access to {module} first.',
    footer: 'If you think this is a mistake, ask an admin to check your role.',
  },
  blocked: {
    title: 'Your account is blocked',
    body: "The {brand} admins blocked your account. While it stays blocked you can't use the commands.",
  },
  error: {
    title: 'Something went wrong',
    body: 'Try again in a few seconds.',
    timeoutTitle: 'The server did not answer in time',
    timeoutBody: 'Check the result before trying again: the action may already have gone through.',
    footer: 'Code {code} · tell an admin if it happens again',
  },
  notFound: {
    title: 'Not found',
    body: 'It may have been deleted, or the id is wrong.',
  },
  conflict: {
    title: 'It changed in the meantime',
    body: 'Someone else changed it first. Check the current state and try again.',
  },
  invalid: {
    title: 'Some values are not valid',
    body: 'Check what you entered and try again.',
  },
  unregistered: {
    title: 'This server is not linked yet',
    body: 'An admin must register it on the website before the commands work.',
    button: 'Register the server',
  },
  serverOnly: {
    title: 'Only in a server',
    body: 'This works inside a Discord server, not in direct messages.',
  },
  moduleOff: {
    title: 'The {module} module is not active',
    body: 'Admins can turn it on from the website, in Admin → Features.',
  },
  stale: {
    title: 'This button no longer works',
    body: 'The message is out of date. Run the command again.',
  },
  confirm: {
    genericTitle: 'Are you sure?',
    genericBody: 'This is hard to undo.',
    genericButton: 'Confirm',
    expires: 'The confirmation expires in 60 seconds.',
    back: 'Back',
    expiredTitle: 'The confirmation expired',
    expiredBody: 'Nothing changed. Run the command again if you still want to.',
    cancelledTitle: 'Cancelled',
    cancelledBody: 'Nothing changed.',
    doneTitle: 'Done',
  },
  page: {
    label: 'Page {page} of {pages}',
  },
  actions: {
    openOnSite: 'Open on the website',
  },
  modules: {
    dashboard: 'General',
    users: 'Members',
    albion_link: 'Albion',
    notifications: 'Notifications',
    audit: 'Audit log',
    admin: 'Administration',
    events: 'Events',
    comps: 'Comps and builds',
    splits: 'Splits',
    bank: 'Bank',
    regears: 'Regear',
    warns: 'Moderation',
    progression: 'Progression',
    battles: 'Battles',
    intel: 'Intel',
    tests: 'Combat tests',
    siphoned: 'Siphoned energy',
    giveaways: 'Giveaways',
    applications: 'Applications',
    alliance: 'Alliance',
    sync: 'Sync',
    members: 'Members',
    discord: 'Discord',
  },
} as const;
