/** Copy of the warn module: `/warn issue|list|revoke|ack`, the user menu, the DM. */
export const warn = {
  command: {
    description: 'Disciplinary warns',
  },
  menu: {
    name: 'Warn',
  },
  issue: {
    description: 'Issue a warn to a member',
    options: {
      user: 'Member to warn',
      reason: 'Why the warn is issued',
      severity: 'Severity (default: warning)',
      multiplier: 'XP multiplier to attach, from 0 to 5',
      days: 'How many days the multiplier lasts',
    },
  },
  list: {
    description: "Show a member's warns, or the members who reached the threshold",
    options: {
      user: 'Member whose warns to show',
    },
  },
  revoke: {
    description: 'Revoke a warn by its id',
    options: {
      id: 'Warn id',
    },
  },
  ack: {
    description: 'Take charge of a member who reached the threshold',
    options: {
      id: 'Escalation id',
    },
  },
  severity: {
    note: 'note',
    warn: 'warning',
    strike: 'strike',
  },
  severityChoice: {
    note: 'Note',
    warn: 'Warning',
    strike: 'Strike',
  },
  issued: {
    title: 'Warn recorded for {user}',
    severity: 'Severity **{severity}**',
    activeOf: 'active warns **{active} of {threshold}**',
    active: 'active warns **{active}**',
    multiplierUntil: 'XP multiplier **×{multiplier}** until {until}',
    multiplier: 'XP multiplier **×{multiplier}**',
    dmSent: 'We sent them a direct message.',
    dmFailed: 'We could not message them privately: their direct messages are closed.',
    undo: 'To undo it: `/warn revoke id:{id}`',
  },
  notMember: {
    title: '{user} is not in this server',
    body: 'You can only warn members of this server.',
  },
  dm: {
    area: 'Moderation',
    title: 'You received a warn',
    reason: 'Reason: “{reason}”',
    severity: 'Severity **{severity}**',
    activeOf: 'Active warns **{active} of {threshold}**. At {threshold} the officers review your case.',
    reached: 'You reached {threshold} active warns: the officers will review your case.',
    active: 'Active warns **{active}**.',
    footer: 'Think it is a mistake? Open a ticket with the officers.',
  },
  member: {
    title: {
      one: 'Warns of {user} · 1 active',
      other: 'Warns of {user} · {count} active',
    },
    line: '**#{id}** {severity} · {date} · “{reason}”',
    revokedLine: '~~#{id}~~ {severity} · {date} · revoked',
    expires: 'multiplier until {until}',
    cleanTitle: '{user} has a clean record',
    cleanBody: 'No warns on file.',
    more: 'Showing the latest {shown} of {total}. The full history is on the website.',
    revokePlaceholder: 'Revoke a warn…',
    revokeOption: '#{id} · {severity}',
  },
  escalations: {
    title: {
      one: 'Threshold reached · 1 member',
      other: 'Threshold reached · {count} members',
    },
    line: '{user} has **{count}** active warns of {threshold}.',
    ack: 'Take charge',
    profile: 'Profile',
    noneTitle: 'No threshold reached',
    noneBody: 'No member has reached the warn threshold.',
    recent: '**Latest warns**',
    recentLine: '**#{id}** {user} · {severity} · {date} · “{reason}”',
    recentEmpty: 'No warns recorded yet.',
  },
  revoked: {
    confirmTitle: 'Revoke warn #{id}?',
    confirmBody: 'It stays in the history as revoked and stops counting toward the threshold.',
    confirmButton: 'Revoke warn',
    doneTitle: 'Warn #{id} revoked',
    doneBody: 'It stays in the history as revoked.',
  },
  acked: {
    doneTitle: 'Taken in charge',
    doneBody: 'The escalation of {user} is now marked as handled by you.',
    alreadyTitle: 'Already taken in charge',
    alreadyBody: 'Another officer took it in charge first.',
  },
  form: {
    title: 'Warn {user}',
    reason: 'Reason',
    reasonPlaceholder: 'What happened, in one or two sentences',
    severity: 'Severity',
  },
} as const;
