import type { Copy } from '../schema.js';

export const intel: Copy['intel'] = {
  command: {
    description: 'Report intel della gilda, o di un membro',
    options: {
      user: 'Membro da cercare (vuoto: il report della gilda)',
    },
  },
  period: '🕒 {from} – {to}',
  periods: {
    placeholder: 'Periodo…',
    days: { one: '{count} giorno', other: '{count} giorni' },
  },
  record: '⚔️ Scontri **{fights}** · 🏆 **{wins}** · 💀 **{losses}** · **{rate}%**',
  report: {
    title: '📊 Report della gilda',
    combat: '🎯 K/D **{kd}** · fama **{fame}** · 📈 IP **{ours}** vs **{theirs}**',
    extra: '💀 Morti {deaths} · 💰 perso {silver} · 🔥 {streak} di fila',
    threats: '**⚠️ Minacce principali**',
    threat: '**{name}** ({guild}) · {wins}–{losses} · ultima {date}',
    noThreats: 'Nessun avversario registrato in questo periodo.',
    best: '🏆 Miglior scontro {date} contro {opponent} · {kills}–{deaths}',
    bestUnknown: '🏆 Miglior scontro {date} · {kills}–{deaths}',
    openThreat: 'Apri una minaccia…',
    emptyTitle: {
      one: '📊 Nessuno scontro nell’ultimo giorno',
      other: '📊 Nessuno scontro negli ultimi {count} giorni',
    },
  },
  player: {
    title: '📊 {name}',
    combat: '🎯 K/D **{kd}** · uccisioni {kills} · morti {deaths} · fama **{fame}**',
    activity: '✅ Iscrizioni {signed} · presenza {fill}% · 💰 perso {silver} · 🔥 {streak} di fila',
    recent: '**Scontri recenti**',
    fight: '{icon} {date} · {opponent} · {kills}–{deaths}',
    unknownOpponent: 'sconosciuto',
    noFights: 'Nessuno scontro in questo periodo.',
    unlinked: '⚠️ Nessun personaggio collegato: gli scontri non vengono contati',
    notMemberTitle: '⚠️ {user} non è in questo server',
    button: 'Scheda',
  },
  scout: {
    title: '🕵️ {name}',
    guild: '🛡️ {guild} · {category}',
    alliance: '🛡️ {guild} ({alliance}) · {category}',
    stats: '👥 **{players}** giocatori · 📈 IP **{ip}** · ⚔️ vista in **{battles}** battaglie',
    roles: '**Ruoli** {roles}',
    weapons: '**Armi** {weapons}',
    record: '🏆 Il nostro bilancio contro **{wins}**–**{losses}**',
    counter: '💡 Counter consigliato **{name}**',
    seen: 'Vista l’ultima volta {date}',
    button: 'Scheda scout',
  },
};
