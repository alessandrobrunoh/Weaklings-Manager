import type { Copy } from '../schema.js';

export const help: Copy['help'] = {
  command: {
    description: 'Mostra i comandi che puoi usare in questo server',
  },
  area: 'Comandi',
  title: 'Cosa puoi fare qui',
  introRole: 'Comandi consentiti al ruolo **{role}**',
  intro: 'Solo i comandi che puoi usare',
  empty: 'Per ora qui non hai comandi disponibili.',
  membersGroup: 'Membri',
  officerGroup: 'Con permessi',
  hidden: {
    one: '1 comando nascosto perché richiede permessi che non hai.',
    other: '{count} comandi nascosti perché richiedono permessi che non hai.',
  },
  detailsPlaceholder: 'Dettagli di un comando…',
  menuUser: 'dal menu App su un membro',
  menuMessage: 'dal menu App su un messaggio',
  detailFooter: 'Vedi solo le parti che puoi usare.',
};
