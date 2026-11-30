/** Copy of the notifications module: `/notify broadcast` and its form. */
export const notifications = {
  command: {
    description: 'Website notifications',
  },
  broadcast: {
    description: 'Send a notification to every member on the website',
    formTitle: 'Notify every member',
    title: 'Title',
    titlePlaceholder: 'Website maintenance on Saturday at 10:00',
    body: 'Message',
    bodyPlaceholder: 'What members read when they open the notification.',
    doneTitle: 'Notification sent',
    doneBody: {
      one: '“{title}” reaches {count} member in the website notifications.',
      other: '“{title}” reaches {count} members in the website notifications.',
    },
    emptyTitle: 'The notification is empty',
    emptyBody: 'Write a title and a message, then send it again.',
  },
} as const;
