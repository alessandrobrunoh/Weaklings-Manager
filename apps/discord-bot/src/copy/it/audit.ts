import type { Copy } from '../schema.js';

export const audit: Copy['audit'] = {
  command: {
    description: 'Le ultime azioni salvate nel registro',
  },
  area: 'Registro',
  areas: {
    all: 'Tutte',
    roles: 'Ruoli',
    settings: 'Impostazioni',
  },
  recent: {
    title: 'Ultime azioni',
    searching: '🔎 Azioni che contengono «{search}»',
    entity: '{type} #{id}',
    user: 'utente #{id}',
    areaPlaceholder: 'Area…',
    searchButton: 'Cerca',
    emptyTitle: 'Ancora nessuna azione registrata',
    emptyAreaTitle: 'Nessuna azione in {area}',
    emptySearchTitle: 'Nessuna azione con «{search}»',
    emptyBody: 'Il sito registra qui quello che cambiano gli officer e il bot.',
    button: 'Registro',
  },
  search: {
    formTitle: 'Cerca nel registro',
    label: "Testo nell'azione",
    placeholder: 'ad esempio WITHDRAW',
  },
};
