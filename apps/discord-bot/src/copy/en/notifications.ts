/** Copy of the notifications module: `/notify` and its form. */
export const notifications = {
  command: {
    description: 'Send a notification to every member on the website',
  },
  area: 'Notifications',
  broadcast: {
    formTitle: '📢 Notify every member',
    title: 'Title',
    titlePlaceholder: 'Website maintenance on Saturday at 10:00',
    body: 'Message',
    bodyPlaceholder: 'What members read when they open the notification.',
    doneTitle: 'Notification sent',
    doneBody: {
      one: '📢 “{title}” · 👥 {count} member',
      other: '📢 “{title}” · 👥 {count} members',
    },
    emptyTitle: 'The notification is empty',
    emptyBody: 'It needs a title and a message.',
    retry: 'Rewrite',
  },
} as const;
