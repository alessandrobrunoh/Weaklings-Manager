import type { Copy } from '../schema.js';

export const progression: Copy['progression'] = {
  xp: {
    description: 'XP stagionali dei membri',
    adjust: {
      description: 'Cambia XP, livello o moltiplicatore di un membro',
      options: {
        user: 'Il membro',
        mode: 'Cosa cambiare',
        value: 'XP da aggiungere (negativi li tolgono), XP o livello da impostare, o il moltiplicatore da 0 a 5',
        reason: 'Il motivo (resta nello storico)',
        days: 'Per un moltiplicatore: quanti giorni dura (vuoto: senza scadenza)',
      },
    },
    mode: {
      add: 'Aggiungi XP',
      set: 'Imposta XP',
      level: 'Imposta livello',
      multiplier: 'Imposta moltiplicatore',
    },
  },
  rank: {
    description: 'Livello e posizione nella stagione',
    options: {
      member: 'Un altro membro (officer)',
    },
  },
  leaderboard: {
    description: 'La classifica della stagione, con la tua posizione',
  },
  season: {
    area: 'Stagione {season}',
    areaNone: 'Stagione',
  },
  rankView: {
    title: '{user} · livello {level}',
    xp: '{xp} / {next} XP',
    xpMax: '{xp} XP · livello massimo',
    position: 'Posizione **#{rank}**',
    positionOf: 'Posizione **#{rank}** su {total}',
    multiplier: 'moltiplicatore ×{multiplier}',
    toNext: '{xp} XP al livello {level}',
    maxLevel: 'Hai raggiunto il livello massimo',
    nextRank: 'Prossimo grado **{rank}** al livello {level} · mancano {xp} XP',
    nextRankAt: 'Prossimo grado **{rank}** al livello {level}',
    nextReward: 'Prossima ricompensa **{title}** al livello {level} · {kind}',
    rewardKind: {
      title: 'titolo',
      discord_role: 'ruolo Discord',
      silver: 'argento',
      item: 'oggetto',
      buff: 'buff',
      achievement: 'traguardo',
      other: 'ricompensa',
    },
    noSeasonTitle: 'Nessuna stagione attiva',
    noSeasonBody: 'Quando gli admin aprono una stagione, qui compaiono XP e livelli.',
  },
  board: {
    title: 'Classifica · Stagione {season}',
    titleNone: 'Classifica',
    line: '{place} **{name}** · livello {level} · {xp} XP',
    you: 'Tu',
    youLine: '**{rank}. {you}** · livello {level} · {xp} XP',
    emptyTitle: 'Ancora nessun XP',
    emptyBody: 'Finora nessuno ha guadagnato XP in questa stagione.',
  },
  adjusted: {
    title: 'XP aggiornati per {user}',
    add: '**{sign}{amount} XP**',
    set: 'XP impostati a **{amount}**',
    level: 'Livello impostato a **{level}**',
    multiplier: 'Moltiplicatore **×{multiplier}**',
    multiplierUntil: 'Moltiplicatore **×{multiplier}** fino a {until}',
    reason: 'motivo «{reason}»',
    now: 'ora livello {level} · {xp} XP',
  },
  invalid: {
    title: 'Quel valore non va bene',
    add: 'Gli XP da aggiungere devono essere un numero intero diverso da zero.',
    set: 'Gli XP da impostare devono essere un numero intero, da zero in su.',
    level: 'Il livello deve essere un numero intero, da 1 in su.',
    multiplier: 'Il moltiplicatore va da 0 a 5.',
    days: 'I giorni valgono solo per un moltiplicatore.',
  },
  notMember: {
    title: '{user} non è in questo server',
    body: 'Solo i membri di questo server hanno XP stagionali.',
  },
  achievement: {
    area: 'Traguardo',
    earned: '{user} ha ottenuto questo traguardo.',
    tier: 'Tier {tier}',
    rarity: 'posseduto da {percent}% dei membri',
  },
};
