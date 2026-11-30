import type { Copy } from '../schema.js';

export const warn: Copy['warn'] = {
  command: {
    description: 'Warn disciplinari',
  },
  menu: {
    name: 'Warn',
  },
  issue: {
    description: 'Dai un warn a un membro',
    options: {
      user: 'Membro a cui dare il warn',
      reason: 'Perché dai il warn',
      severity: 'Gravità (predefinita: avvertimento)',
      multiplier: 'Moltiplicatore XP da applicare, da 0 a 5',
      days: 'Per quanti giorni vale il moltiplicatore',
    },
  },
  list: {
    description: 'Mostra i warn di un membro, o chi ha raggiunto la soglia',
    options: {
      user: 'Membro di cui vedere i warn',
    },
  },
  revoke: {
    description: 'Revoca un warn dal suo id',
    options: {
      id: 'Id del warn',
    },
  },
  ack: {
    description: 'Prendi in carico un membro che ha raggiunto la soglia',
    options: {
      id: 'Id della segnalazione',
    },
  },
  severity: {
    note: 'nota',
    warn: 'avvertimento',
    strike: 'grave',
  },
  severityChoice: {
    note: 'Nota',
    warn: 'Avvertimento',
    strike: 'Grave',
  },
  issued: {
    title: 'Warn registrato per {user}',
    severity: 'Gravità **{severity}**',
    activeOf: 'warn attivi **{active} su {threshold}**',
    active: 'warn attivi **{active}**',
    multiplierUntil: 'moltiplicatore XP **×{multiplier}** fino a {until}',
    multiplier: 'moltiplicatore XP **×{multiplier}**',
    dmSent: 'Gli abbiamo mandato un messaggio privato.',
    dmFailed: 'Non siamo riusciti a scrivergli in privato: ha i messaggi diretti chiusi.',
    undo: 'Per annullarlo: `/warn revoke id:{id}`',
  },
  notMember: {
    title: '{user} non è in questo server',
    body: 'Puoi dare warn solo ai membri di questo server.',
  },
  dm: {
    area: 'Moderazione',
    title: 'Hai ricevuto un warn',
    reason: 'Motivo: «{reason}»',
    severity: 'Gravità **{severity}**',
    activeOf: 'Warn attivi **{active} su {threshold}**. A {threshold} gli officer valutano il tuo caso.',
    reached: 'Hai raggiunto {threshold} warn attivi: gli officer valuteranno il tuo caso.',
    active: 'Warn attivi **{active}**.',
    footer: 'Pensi che sia un errore? Apri un ticket con gli officer.',
  },
  member: {
    title: {
      one: 'Warn di {user} · 1 attivo',
      other: 'Warn di {user} · {count} attivi',
    },
    line: '**#{id}** {severity} · {date} · «{reason}»',
    revokedLine: '~~#{id}~~ {severity} · {date} · revocato',
    expires: 'moltiplicatore fino a {until}',
    cleanTitle: '{user} ha la fedina pulita',
    cleanBody: 'Nessun warn registrato.',
    more: 'Mostrati gli ultimi {shown} su {total}. Lo storico completo è sul sito.',
    revokePlaceholder: 'Revoca un warn…',
    revokeOption: '#{id} · {severity}',
  },
  escalations: {
    title: {
      one: 'Soglia raggiunta · 1 membro',
      other: 'Soglia raggiunta · {count} membri',
    },
    line: '{user} ha **{count}** warn attivi su {threshold}.',
    ack: 'Prendi in carico',
    profile: 'Profilo',
    noneTitle: 'Nessuna soglia raggiunta',
    noneBody: 'Nessun membro ha raggiunto la soglia di warn.',
    recent: '**Ultimi warn**',
    recentLine: '**#{id}** {user} · {severity} · {date} · «{reason}»',
    recentEmpty: 'Ancora nessun warn registrato.',
  },
  revoked: {
    confirmTitle: 'Revocare il warn #{id}?',
    confirmBody: 'Resta nello storico come revocato e smette di contare per la soglia.',
    confirmButton: 'Revoca warn',
    doneTitle: 'Warn #{id} revocato',
    doneBody: 'Resta nello storico come revocato.',
  },
  acked: {
    doneTitle: 'Presa in carico',
    doneBody: 'La soglia di {user} ora risulta gestita da te.',
    alreadyTitle: 'Già presa in carico',
    alreadyBody: "Un altro officer l'ha presa in carico prima di te.",
  },
  form: {
    title: 'Warn a {user}',
    reason: 'Motivo',
    reasonPlaceholder: "Cos'è successo, in una o due frasi",
    severity: 'Gravità',
  },
};
