import type { Copy } from '../schema.js';

export const audit: Copy['audit'] = {
  command: {
    description: 'Registro delle azioni',
  },
  recent: {
    description: 'Le ultime azioni salvate nel registro',
    options: {
      action: 'Solo le azioni il cui nome contiene questo testo, ad esempio bank',
    },
    title: 'Ultime azioni',
    titleFiltered: 'Ultime azioni che contengono «{action}»',
    entity: '{type} #{id}',
    user: "dall'utente #{id}",
    emptyTitle: 'Ancora nessuna azione registrata',
    emptyFilteredTitle: 'Nessuna azione contiene «{action}»',
    emptyBody: 'Il sito registra qui quello che cambiano gli officer e il bot.',
    button: 'Apri il registro',
  },
};
