import type { Copy } from '../schema.js';

export const battles: Copy['battles'] = {
  command: {
    description: 'Battaglie della gilda',
  },
  list: {
    description: 'Le battaglie recenti della gilda',
    options: {
      page: 'Pagina da mostrare (predefinita: 1)',
    },
    title: 'Battaglie recenti',
    row: '{icon} **#{id}** · {date}',
    open: 'Apri',
    emptyTitle: 'Ancora nessuna battaglia',
    emptyBody: 'Le battaglie della gilda compaiono qui dopo che il sito le ha sincronizzate.',
  },
  view: {
    description: 'Mostra il report di una battaglia',
    options: {
      id: 'ID della battaglia, da /battle list o dal sito',
    },
  },
  scout: {
    description: 'Registra in Intel le comp nemiche di una battaglia',
    options: {
      id: 'ID della battaglia, da /battle list o dal sito',
    },
    doneTitle: {
      one: 'Battaglia #{id}: {count} comp registrata',
      other: 'Battaglia #{id}: {count} comp registrate',
    },
    line: '**{name}** · {guild} · {category} · {players}',
    created: 'nuovo scout',
    merged: 'unita a uno scout esistente',
    linked: 'già registrata',
    noneTitle: 'Niente da registrare nella battaglia #{id}',
    noneBody: 'Tutte le gilde presenti combattono dalla nostra parte.',
    missingTitle: 'La battaglia #{id} non è ancora salvata',
    missingBody: 'Intel registra le battaglie che il sito ha già sincronizzato. Riprova tra qualche minuto.',
  },
  area: 'Battaglia',
  outcome: {
    victory: 'Vittoria',
    defeat: 'Sconfitta',
    draw: 'Pareggio',
    unknown: 'Esito sconosciuto',
  },
  count: {
    kills: { one: '{count} uccisione', other: '{count} uccisioni' },
    deaths: { one: '{count} morto', other: '{count} morti' },
    players: { one: '{count} giocatore', other: '{count} giocatori' },
    guilds: { one: '{count} gilda', other: '{count} gilde' },
  },
  report: {
    title: '{outcome} · {date}',
    duration: 'Durata {duration}',
    ours: 'Fama uccisioni **{fame}** · morti **{deaths}**',
    totals: 'Fama uccisioni totale **{fame}** · uccisioni **{kills}**',
    best: 'miglior giocatore **{name}**',
    event: 'Evento **{title}**',
    site: 'Dettaglio sul sito',
    scout: 'Scout in intel',
    footer: 'Battaglia #{id}',
  },
};
