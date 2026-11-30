import type { Copy } from '../schema.js';

export const help: Copy['help'] = {
  command: {
    description: 'Mostra i comandi che puoi usare in questo server',
  },
  area: 'Comandi',
  title: 'Cosa puoi fare qui',
  introRole: 'Vedi i comandi consentiti al tuo ruolo **{role}**.',
  intro: 'Vedi i comandi che puoi usare in questo server.',
  empty: 'Per ora qui non hai comandi disponibili.',
  hidden: {
    one: '1 comando nascosto perché richiede permessi che non hai.',
    other: '{count} comandi nascosti perché richiedono permessi che non hai.',
  },
  legacy: 'Altri comandi sono in aggiornamento: scrivi / per vederli tutti.',
  detailsPlaceholder: 'Dettagli di un comando…',
  detailTitle: '/{command}',
  detailFooter: 'Vedi solo le parti che puoi usare.',
};
