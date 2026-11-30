import type { Copy } from '../schema.js';

export const comps: Copy['comps'] = {
  build: {
    command: {
      description: 'Build',
    },
    view: {
      description: 'Mostra una build con tutti gli oggetti in una sola immagine',
      options: {
        name: 'Nome completo: Nome Categoria Creatore, senza trattini',
      },
    },
    area: 'Build',
    title: '{name} · {role}',
    meta: 'Categoria **{category}** · creata da **{creator}**',
    metaNoCategory: 'Creata da **{creator}**',
    image: 'Oggetti di {name}',
    items: '**Oggetti**',
    item: '**{slot}** {item}',
    noItems: 'Questa build non ha ancora oggetti.',
    notFoundTitle: 'Build non trovata',
    notFoundBody: 'Scrivi il nome completo nel formato `Nome Categoria Creatore`, senza trattini, oppure sceglilo dalla lista.',
    manyTitle: 'Più build corrispondono',
    loadout: {
      main: 'Principale',
      swap: 'Cambio',
    },
  },
  comp: {
    command: {
      description: 'Comp',
    },
    view: {
      description: 'Mostra una comp e le sue build',
      options: {
        name: 'Nome della comp',
      },
    },
    title: '{name} · {players}',
    meta: 'Categoria **{category}** · creata da **{creator}**',
    metaNoCategory: 'Creata da **{creator}**',
    empty: 'Questa comp non ha ancora build.',
    notFoundTitle: 'Comp non trovata',
    notFoundBody: 'Controlla il nome, oppure scegli la comp dalla lista.',
    manyTitle: 'Più comp corrispondono',
    players: { one: '{count} giocatore', other: '{count} giocatori' },
  },
  pick: 'Scegline una dalla lista, oppure scrivi il nome completo:',
  more: '…e altre {count}.',
  slot: {
    head: 'Testa',
    armor: 'Armatura',
    shoes: 'Scarpe',
    weapon: 'Arma',
    off_hand: 'Mano secondaria',
    cape: 'Mantello',
    bag: 'Borsa',
    mount: 'Cavalcatura',
    food: 'Cibo',
    potion: 'Pozione',
  },
};
