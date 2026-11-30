import type { Copy } from '../schema.js';

export const albion: Copy['albion'] = {
  command: {
    description: 'Il tuo personaggio di Albion Online, ricerca giocatori e roster della gilda',
  },
  register: {
    description: 'Collega il tuo personaggio con il nome in gioco',
    options: {
      ign: 'Il nome del personaggio, esattamente come in gioco',
    },
  },
  link: {
    description: 'Collega un personaggio scelto dalla ricerca',
    options: {
      player: 'Inizia a scrivere il nome del personaggio',
      user: 'Collegalo a un altro membro (officer)',
    },
  },
  unlink: {
    description: 'Scollega il tuo personaggio',
    options: {
      user: 'Scollega il personaggio di un altro membro (officer)',
    },
  },
  player: {
    description: 'Cerca un giocatore di Albion Online',
    options: {
      name: 'Nome del giocatore',
    },
  },
  roster: {
    description: 'Sfoglia il roster della gilda in gioco',
    options: {
      search: 'Filtra per nome',
    },
  },
  linked: {
    title: 'Personaggio collegato',
    titleFor: 'Personaggio collegato a {user}',
    guild: 'gilda {guild}',
    alliance: 'alleanza {alliance}',
    noGuild: 'senza gilda',
    body: 'Ora puoi iscriverti agli eventi.',
    bodyFor: 'Ora può iscriversi agli eventi.',
    already: 'Era già collegato: non è cambiato niente.',
  },
  errors: {
    notFoundTitle: 'Nessun personaggio si chiama «{name}»',
    notFoundBody: 'Controlla come è scritto, oppure cercalo con `/albion link`.',
    ambiguousTitle: 'Più personaggi si chiamano «{name}»',
    ambiguousBody: "Usa `/albion link` e scegli il tuo dall'elenco.",
    takenTitle: 'Quel personaggio è di qualcun altro',
    takenBody: 'È collegato a un altro account. Un officer può spostarlo con `/albion link user:`.',
    notMemberTitle: '{user} non è in questo server',
    notMemberBody: 'Puoi collegare solo i membri di questo server.',
  },
  unlinked: {
    title: 'Personaggio scollegato',
    titleFor: 'Personaggio di {user} scollegato',
    body: 'Collegane un altro con `/albion register` o `/albion link`.',
    noneTitle: 'Nessun personaggio collegato',
    noneBody: "Non c'era niente da scollegare.",
  },
  lookup: {
    guild: 'Gilda **{guild}**',
    alliance: 'alleanza **{alliance}**',
    noGuild: 'Senza gilda',
    fame: 'Kill fame **{kill}** · death fame **{death}** · rapporto **{ratio}**',
    pve: 'Fama PvE **{pve}** · raccolta **{gathering}** · crafting **{crafting}**',
    others: 'Altri risultati: {names}',
    intel: 'Scheda intel',
    partial: 'La ricerca di Albion non risponde: abbiamo cercato solo nel roster della gilda.',
    noneTitle: 'Nessun giocatore si chiama «{name}»',
    noneBody: 'Albion non ha trovato nessuno con quel nome.',
    statsMissing: 'Albion non ha mandato le statistiche di questo giocatore.',
  },
  rosterView: {
    title: {
      one: 'Roster · {guild} · 1 membro',
      other: 'Roster · {guild} · {count} membri',
    },
    titleSearch: {
      one: 'Roster · «{search}» · 1 membro',
      other: 'Roster · «{search}» · {count} membri',
    },
    line: '**{name}** · kill fame {fame}',
    lineNoFame: '**{name}**',
    emptyTitle: 'Nessuno trovato',
    emptyBody: 'Nessun membro della gilda corrisponde alla ricerca.',
    guildFallback: 'gilda',
  },
};
