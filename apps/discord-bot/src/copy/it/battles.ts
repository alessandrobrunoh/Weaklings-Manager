import type { Copy } from '../schema.js';

export const battles: Copy['battles'] = {
  command: {
    description: 'Le battaglie recenti della gilda, o il report di una',
    options: {
      id: 'Battaglia da aprire: sceglila o scrivi il suo ID (vuoto: la lista)',
    },
  },
  list: {
    area: 'Battaglie',
    title: '⚔️ Battaglie recenti',
    row: '{icon} **#{id}** · {date}',
    statsOurs: '⚔️ {kills} · 💀 {deaths} · 👥 {players}',
    statsTotal: '⚔️ {kills} · 👥 {players}',
    open: 'Apri',
    filter: {
      placeholder: 'Filtra…',
      all: 'Tutte',
      victory: 'Vittorie',
      defeat: 'Sconfitte',
    },
    emptyTitle: '⚔️ Ancora nessuna battaglia',
    emptyBody: 'Compaiono qui dopo che il sito le ha sincronizzate.',
    emptyFilteredTitle: '⚔️ Nessuna battaglia con questo filtro',
    emptyFilteredBody: 'Scegli un altro filtro per vedere le altre.',
  },
  scout: {
    doneTitle: {
      one: '✅ Battaglia #{id} · {count} comp',
      other: '✅ Battaglia #{id} · {count} comp',
    },
    created: '🆕 **{name}** · {guild} · {category} · 👥 {players}',
    merged: '🔗 **{name}** · {guild} · {category} · unita a uno scout',
    linked: '♻️ **{name}** · già registrata',
    open: 'Apri una comp…',
    noneTitle: '🤝 Niente da registrare',
    noneBody: 'Nella battaglia #{id} tutte le gilde erano dalla nostra parte.',
    missingTitle: '⏳ Battaglia #{id} non ancora salvata',
    missingBody: 'Riprova tra qualche minuto.',
    retry: '🔁 Riprova',
  },
  area: 'Battaglia',
  outcome: {
    victory: 'Vittoria',
    defeat: 'Sconfitta',
    draw: 'Pareggio',
    unknown: 'Esito sconosciuto',
  },
  count: {
    players: { one: '👥 **{count}** giocatore', other: '👥 **{count}** giocatori' },
    guilds: { one: '🛡️ **{count}** gilda', other: '🛡️ **{count}** gilde' },
  },
  report: {
    when: '🕒 {date}',
    duration: '⏱️ {duration}',
    event: '🗓️ **{title}**',
    ours: '⚔️ Fama **{fame}** · 💀 Morti **{deaths}**',
    totals: '⚔️ Fama **{fame}** · uccisioni **{kills}**',
    site: '📊 Dettaglio',
  },
  pick: {
    choice: '{icon} #{id} · {date} · {players} giocatori',
  },
};
