import type { Copy } from '../schema.js';

export const notifications: Copy['notifications'] = {
  command: {
    description: 'Notifiche del sito',
  },
  broadcast: {
    description: 'Manda una notifica sul sito a tutti i membri',
    formTitle: 'Notifica a tutti i membri',
    title: 'Titolo',
    titlePlaceholder: 'Manutenzione del sito sabato alle 10:00',
    body: 'Messaggio',
    bodyPlaceholder: 'Quello che i membri leggono quando aprono la notifica.',
    doneTitle: 'Notifica inviata',
    doneBody: {
      one: '«{title}» arriva a {count} membro nelle notifiche del sito.',
      other: '«{title}» arriva a {count} membri nelle notifiche del sito.',
    },
    emptyTitle: 'La notifica è vuota',
    emptyBody: 'Scrivi un titolo e un messaggio, poi inviala di nuovo.',
  },
};
