import type { Copy } from '../schema.js';

export const intel: Copy['intel'] = {
  command: {
    description: 'Intel della gilda',
  },
  period: '{from} – {to}',
  record: 'Scontri **{fights}** · vinti **{wins}**, persi **{losses}** · percentuale di vittorie **{rate}%**',
  combat: 'Uccisioni **{kills}** · morti **{deaths}** · K/D **{kd}** · fama uccisioni **{fame}**',
  report: {
    description: 'Riassunto del report della gilda degli ultimi 30 giorni',
    title: 'Report della gilda',
    power: 'IP medio **{ours}** contro **{theirs}** · silver perso **{silver}** · vittorie di fila **{streak}**',
    threats: '**Minacce principali**',
    threat: '**{name}** ({guild}) · {wins}–{losses} · ultima volta {date}',
    noThreats: 'Nessun avversario registrato in questo periodo.',
    best: 'Scontro migliore {date} contro {opponent} · {kills}–{deaths}',
    bestUnknown: 'Scontro migliore {date} · {kills}–{deaths}',
    emptyTitle: 'Nessuno scontro negli ultimi 30 giorni',
    emptyBody: 'Il report si riempie man mano che il sito sincronizza le battaglie.',
    button: 'Apri il report',
  },
  player: {
    description: 'Lo storico di combattimento di un membro negli ultimi 30 giorni',
    options: {
      user: 'Membro da cercare',
    },
    activity: 'Iscrizioni **{signed}** · presenza **{fill}%** · silver perso **{silver}** · vittorie di fila **{streak}**',
    recent: '**Scontri recenti**',
    fight: '{icon} {date} · {opponent} · {kills}–{deaths}',
    unknownOpponent: 'avversario sconosciuto',
    noFights: 'Nessuno scontro in questo periodo.',
    unlinked: 'Nessun personaggio Albion collegato: gli scontri di questo membro non vengono contati.',
    notMemberTitle: '{user} non è in questo server',
    notMemberBody: "L'intel riguarda i membri di questo server.",
    button: 'Apri la scheda',
  },
};
