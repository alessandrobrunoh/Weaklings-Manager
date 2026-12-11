import type { Copy } from '../schema.js';

export const comps: Copy['comps'] = {
  build: {
    command: {
      description: 'Pubblica una build con tutti gli oggetti in una sola immagine',
      options: {
        name: 'Nome completo: Nome Categoria Creatore, senza trattini',
      },
    },
    area: 'Build',
    title: '🧩 {name}',
    createdBy: 'Creata da {creator}',
    image: 'Oggetti di {name}',
    noItems: 'Questa build non ha ancora oggetti.',
    item: '{icon} **{slot}** {item}',
    textVersion: '📋 Versione testo',
    imageVersion: '🖼️ Immagine',
    notFoundTitle: '🔎 Build non trovata',
    manyTitle: { one: '🔎 {count} build corrisponde', other: '🔎 {count} build corrispondono' },
    pick: 'Build…',
    loadout: {
      main: 'Principale',
      swap: 'Cambio',
    },
  },
  comp: {
    command: {
      description: 'Mostra una comp e le sue build',
      options: {
        name: 'Nome della comp',
      },
    },
    area: 'Comp',
    title: '🧩 {name}',
    players: { one: '👥 {count} giocatore', other: '👥 {count} giocatori' },
    createdBy: 'Creata da {creator}',
    empty: 'Nessuna build',
    addOnSite: 'Aggiungi build sul sito',
    openBuild: 'Apri una build…',
    notFoundTitle: '🔎 Comp non trovata',
    manyTitle: { one: '🔎 {count} comp corrisponde', other: '🔎 {count} comp corrispondono' },
    pick: 'Comp…',
  },
  suggest: 'Forse cercavi:',
  choose: 'Scegli quella giusta:',
  retype: 'Scrivi il nome completo, oppure sceglilo dalla lista mentre scrivi.',
  more: '…e altre {count}: scrivi il nome completo per restringere la ricerca.',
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
