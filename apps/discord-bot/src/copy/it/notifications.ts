import type { Copy } from '../schema.js';

export const notifications: Copy['notifications'] = {
  command: {
    description: 'Manda una notifica sul sito a tutti i membri',
  },
  area: 'Notifiche',
  broadcast: {
    formTitle: '📢 Notifica a tutti i membri',
    title: 'Titolo',
    titlePlaceholder: 'Manutenzione del sito sabato alle 10:00',
    body: 'Messaggio',
    bodyPlaceholder: 'Quello che i membri leggono quando aprono la notifica.',
    doneTitle: 'Notifica inviata',
    doneBody: {
      one: '📢 «{title}» · 👥 {count} membro',
      other: '📢 «{title}» · 👥 {count} membri',
    },
    emptyTitle: 'La notifica è vuota',
    emptyBody: 'Servono un titolo e un messaggio.',
    retry: 'Riscrivi',
  },
};
