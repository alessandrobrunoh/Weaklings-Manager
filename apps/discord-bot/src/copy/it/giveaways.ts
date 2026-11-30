import type { Copy } from '../schema.js';

export const giveaways: Copy['giveaways'] = {
  command: {
    description: 'Giveaway della gilda',
  },
  create: {
    description: 'Crea un giveaway con un premio in argento o in richieste di regear',
  },
  list: {
    description: 'Mostra i giveaway aperti',
    title: { one: '{count} giveaway aperto', other: '{count} giveaway aperti' },
    line: '**{title}** · estrazione {when} · {entries}',
    card: 'scheda',
    more: 'Altri {count} sul sito.',
    emptyTitle: 'Nessun giveaway aperto',
    emptyBody: 'Quando un officer ne crea uno, compare nel canale dei giveaway.',
  },
  draw: {
    description: 'Estrai subito il vincitore di un giveaway',
  },
  cancel: {
    description: 'Annulla un giveaway aperto',
  },
  options: {
    id: 'Id del giveaway (in fondo alla sua scheda)',
  },
  card: {
    draw: 'Estrazione {when} · {relative}',
    entries: { one: '**{count}** partecipante', other: '**{count}** partecipanti' },
    prizes: '**Premi**',
    silver: '{amount} di argento, accreditato in banca di gilda',
    regear: { one: '{count} richiesta di regear', other: '{count} richieste di regear' },
    noPrizes: 'Ancora nessun premio indicato.',
    winner: '🎉 Ha vinto {winner}',
    drawn: 'Estratto',
    cancelled: 'Annullato',
    empty: 'Chiuso senza partecipanti',
    footer: 'Organizza {host} · id del giveaway {id}',
    join: 'Partecipa',
    leave: 'Ritirati',
  },
  quality: {
    normal: 'Normale',
    good: 'Buona',
    outstanding: 'Notevole',
    excellent: 'Eccellente',
    masterpiece: 'Capolavoro',
  },
  joined: {
    title: 'Sei dentro',
    body: 'In bocca al lupo per **{title}**.',
  },
  left: {
    title: 'Ti sei ritirato',
    body: 'Non partecipi più a **{title}**.',
  },
  menu: {
    title: 'Gestisci {title}',
    body: 'Estraendo scegli subito il vincitore. Annullando chiudi il giveaway senza vincitori.',
    draw: 'Estrai ora',
    cancel: 'Annulla giveaway',
  },
  drawConfirm: {
    title: 'Estrarre ora {title}?',
    body: 'Il vincitore viene scelto tra i partecipanti e annunciato nel canale.',
    button: 'Estrai',
  },
  cancelConfirm: {
    title: 'Annullare {title}?',
    body: 'Nessuno vince e la scheda lo mostra come annullato. Non si può tornare indietro.',
    button: 'Annulla giveaway',
  },
  drawn: {
    title: 'Vincitore estratto',
    body: '{winner} vince **{title}**. L’annuncio esce nel canale entro un minuto.',
  },
  drawnEmpty: {
    title: 'Nessuno ha partecipato',
    body: '**{title}** si è chiuso senza vincitori.',
  },
  cancelled: {
    title: 'Giveaway annullato',
    body: '**{title}** è chiuso senza vincitori.',
  },
  winner: {
    title: '🎉 Ha vinto {winner}',
    body: '**{title}** · estratto tra {entries}. Per il ritiro contatta {host}.',
    entries: { one: '{count} partecipante', other: '{count} partecipanti' },
  },
  form: {
    title: 'Nuovo giveaway',
    prize: 'Premio',
    prizeHint: 'Cosa vince il vincitore: diventa il titolo della scheda',
    when: 'Estrazione',
    whenHint: 'Ora del server ({zone}): 2g, 3h30m, sab 21:00 o 24/12 21:00',
    silver: 'Argento (facoltativo)',
    silverHint: 'Accreditato al vincitore in banca di gilda',
    regear: 'Richieste di regear (facoltative)',
    regearHint: 'Si aggiungono alle richieste di regear del vincitore',
    description: 'Descrizione (facoltativa)',
  },
  created: {
    title: 'Giveaway creato',
    body: '**{title}** viene estratto {when}. La scheda compare in {channel} entro un minuto.',
    noChannel: '**{title}** viene estratto {when}. Non c’è un canale dei giveaway: sceglilo sul sito, così la scheda viene pubblicata.',
    items: 'Per mettere in palio oggetti, crea il giveaway dal sito.',
  },
  invalid: {
    whenTitle: 'Non ho capito l’ora dell’estrazione',
    whenBody: '«{value}» non è un’ora che riconosco. Scrivila come 2g, 3h30m, sab 21:00 o 24/12 21:00.',
    pastTitle: 'Quell’ora è già passata',
    pastBody: 'Scegli un’ora di estrazione nel futuro.',
    zoneTitle: 'Il fuso orario del server non è valido',
    zoneBody: 'Un admin deve correggerlo sul sito, in Admin → Integrazione Discord.',
    prizeTitle: 'Aggiungi un premio',
    prizeBody: 'Indica una somma in argento o delle richieste di regear. Per mettere in palio oggetti, crea il giveaway dal sito.',
    numberTitle: '«{value}» non è un numero intero',
    numberBody: 'Scrivi la somma come numero semplice, per esempio 2000000.',
  },
};
