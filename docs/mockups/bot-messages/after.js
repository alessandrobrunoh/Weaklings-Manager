// Proposed messages, one per golden id. Helpers (box, T, b, SEL…) are defined in index.html.
/* global A, box, T, SEP, b, L, off, ROW, SEL, on, USEL, CSEL, SEC, GAL, PAGES, pub, eph, MODAL, F, FS, head, mini, ROLE, OFFICER, REK, VOICE, AT, MASS, DAY */

const C = window.COMMANDS;

// ─── Eventi ──────────────────────────────────────────────────────────────────────────────
C.events = {
  oggi: ['/event list', '/event view', '/event roster', '/event join', '/event leave', '/event vod', '/event create', '/event calendar-refresh',
    '/event edit', '/event cancel', '/event uncancel', '/event start', '/event stop', '/event remind', '/event archive',
    '/event participant add', '/event participant remove', '/event battles link', '/flash', '/join', '/leave'],
  dopo: ['/event [evento]', '/event create', '/event vod', '/flash'],
  note: '`/event` senza argomenti apre la lista con select e Iscriviti; con `evento:` (autocomplete) apre direttamente la card. Modifica, avvio, stop, annulla, ping, partecipanti e battaglie stanno tutti nel menu **⋯ Gestisci**. `/join` e `/leave` li sostituiscono i bottoni.',
};

A('events-announcement', 'Tornano Iscriviti/Lascia nel canale. Iscriviti apre ruolo → build in privato.', pub(box('brand',
  GAL('Banner di Castle Fight'),
  T(head('Evento organizzato'), ROLE, '## ⚔️ [Castle Fight](#)', `### 🕒 <t:${AT}:F>`, `⏳ <t:${AT}:R> · 👥 **3**/20 iscritti · 🔊 ${VOICE}`, `-# Mass alle <t:${MASS}:t> · Comp **Main ZvZ** · Organizza Officer`),
  SEP,
  ROW(b('✅ Iscriviti', 'ok'), b('❌ Lascia', 'no'), L('🧵 Thread'), L('Sito')),
)));

A('events-announcement-cta-unthreaded', 'Stessa forma, rosso e 📣 per la call to arms.', pub(box('err',
  T(head('Call to arms'), ROLE, '## 📣 [Castle Fight](#)', `### 🕒 <t:${AT}:F>`, `⏳ <t:${AT}:R> · 👥 **1** iscritto`, `-# Mass alle <t:${MASS}:t> · Comp **Main ZvZ** · Organizza Officer`),
  SEP,
  ROW(b('✅ Iscriviti', 'ok'), b('❌ Lascia', 'no'), L('Sito')),
)));

A('events-calendar', 'Mostra quanti posti sono presi; la select apre la card dell\'evento in privato con Iscriviti.', [pub(box('brand',
  T(head('Calendario'), '## 🗓️ Eventi in programma', '-# Giorni nel fuso del server · Europe/Rome'),
  SEP,
  T('### Martedì 1 gennaio', `\`21:00\` ⚔️ **Castle Fight** · 👥 3/20 · <#800000000000000001>`, '`21:00` ⚡ **Castle dive** · 🟢 in corso'),
  SEP,
  SEL('Apri un evento…', ['⚔️ Castle Fight · mar 21:00', '⚡ Castle dive · in corso']),
  PAGES(1, 1),
))]);

A('events-card', 'Card nel thread: Iscriviti, Cambia build, Lascia e Gestisci. Le righe del roster hanno l\'icona del ruolo.', pub(box('brand',
  T(head('Evento organizzato', 'In programma'), '## ⚔️ Castle Fight', `### 🕒 <t:${AT}:F>`, `⏳ <t:${AT}:R> · 👥 **3**/3 · 🔊 ${VOICE}`,
    `-# Mass alle <t:${MASS}:t> · Comp **Main ZvZ** · Organizza Officer`, '> Bring \\*\\*sets\\*\\* and food'),
  SEP,
  T('🛡️ **Main Tank** `1/1` · Officer', '💚 **Holy Healer** `1/2` · rek', '🎲 **Fill** `1` · nyx'),
  SEP,
  ROW(b('✅ Iscriviti', 'ok'), b('🔁 Cambia build'), b('❌ Lascia', 'no'), b('⋯ Gestisci')),
  T('-# 3 posti su 3 · aggiornata <t:1893434400:R>'),
)));

A('events-card-final', 'Card chiusa: il riepilogo diventa il titolo secondario.', pub(box('off',
  T(head('Evento organizzato', 'Concluso'), '## ⚔️ Castle Fight', '### 🏁 Durata 1 h 42 min', '👥 **3** partecipanti · ⚔️ **1** battaglia collegata'),
  SEP,
  ROW(b('👥 Roster'), L('📊 Report')),
  T('-# Thread chiuso e archiviato.'),
)));

A('events-card-flash', 'Flash: countdown in evidenza, bottoni colorati.', pub(box('warn',
  T(head('Flash mass'), ROLE, '## ⚡ Castle dive', `### ⏳ Partenza <t:${MASS}:R>`, '👥 **1** viene · lancia Officer'),
  SEP,
  T('**Vengono** · Officer'),
  ROW(b('✅ Vengo', 'ok'), b('❌ Non vengo', 'no'), b('🔔 Ping')),
)));

A('events-flash-ready', 'Conferma a chi lancia la flash.', eph(box('warn',
  T(mini('Flash mass'), '### ⚡ Flash pronta', '⏳ Il ping parte <t:1893434430:R>. Puoi ancora annullarla.'),
  ROW(b('✖ Annulla flash', 'no')),
)));

A('events-joined', 'Dopo l\'iscrizione: subito Cambia build e Lascia.', eph(box('ok',
  T(mini('Castle Fight'), '### ✅ Sei iscritto', `💚 **Holy Healer** · 🕒 mass <t:${MASS}:f>`),
  ROW(b('🔁 Cambia build'), b('❌ Lascia', 'no'), L('🧵 Thread')),
)));

A('events-list', '`/event`: ogni riga ha il suo Iscriviti, più la select per aprire la card.', eph(box('brand',
  T(head('Eventi'), '## 🗓️ Prossimi eventi'),
  SEP,
  SEC(`⚔️ **Castle Fight**\n🕒 <t:${AT}:f> · 👥 3/20\n-# Comp Main ZvZ · Organizza Officer`, b('✅ Iscriviti', 'ok')),
  SEC(`⚡ **Castle dive**\n🕒 <t:${AT}:f> · 👥 1\n-# Flash mass · Organizza Officer`, b('✅ Vengo', 'ok')),
  SEP,
  SEL('Apri un evento…', ['⚔️ Castle Fight', '⚡ Castle dive']),
  PAGES(1, 2),
)));

A('events-manage', 'Un solo menu: azioni in select, partecipanti con il selettore utenti (sostituisce participant add/remove).', eph(box('brand',
  T(mini('Gestisci · Castle Fight'), '### ⋯ Gestisci Castle Fight', '-# Vedi solo le azioni che puoi fare su questo evento.'),
  SEL('Azione…', ['✏️ Modifica', '🔔 Ping iscritti', '▶️ Avvia', '⏹️ Termina', '✖ Annulla evento', '🗄️ Archivia']),
  USEL('➕ Aggiungi partecipanti…'),
  SEL('➖ Togli partecipanti…', ['Officer · Main Tank', 'rek · Holy Healer', 'nyx · Fill'], true),
  ROW(b('⚔️ Collega battaglie'), L('Editor roster')),
)));

A('events-mass', 'Mass call: il canale vocale diventa il titolo secondario, con bottone per entrare.', pub(box('warn',
  T(mini('Castle Fight · Mass'), `${ROLE} ${OFFICER} ${REK}`, '## 📣 Mass ora', `### 🔊 Entrate in ${VOICE}`, `⏳ Start <t:${AT}:R>`, '-# Senza Discord collegato: nyx'),
  ROW(L('🔊 Entra in voce')),
)));

A('events-reminder', 'Promemoria con i bottoni: chi lo legge si iscrive senza cercare la card.', pub(box('warn',
  T(mini('Castle Fight · Promemoria'), ROLE, '## ⏰ Tra 1 ora', `### 🕒 Mass alle <t:${MASS}:t>`, '🧰 Controlla build, riparazioni e cibo.'),
  ROW(b('✅ Iscriviti', 'ok'), b('❌ Lascia', 'no')),
)));

A('events-role-select', 'Passo 1 di 2, i posti liberi dentro le opzioni.', eph(box('brand',
  T(mini('Castle Fight · Iscrizione 1/2'), '### 🎯 Scegli il ruolo'),
  SEL('Ruolo…', ['🎲 Fill', '🛡️ Tank · pieno', '💚 Healer · 1 libero']),
)));

A.add('events-build-select', 'events', 'Passo 2 di 2: la build, con quelle già scelte da altri marcate.', eph(box('brand',
  T(mini('Castle Fight · Iscrizione 2/2'), '### 💚 Scegli la build da Healer'),
  SEL('Build…', ['Holy Healer · 1 libero', 'Hallowfall · 0 liberi', 'Blight · 2 liberi']),
  ROW(b('◀ Cambia ruolo')),
)));

A('events-started', 'Avvio: voce in evidenza, Iscriviti per chi arriva tardi.', pub(box('ok',
  T(mini('Castle Fight'), '## 🟢 Iniziato', `### 🔊 ${VOICE}`, 'Chi arriva tardi può ancora iscriversi.'),
  ROW(b('✅ Iscriviti', 'ok'), L('🔊 Entra in voce')),
)));

// ─── Split ───────────────────────────────────────────────────────────────────────────────
C.splits = {
  oggi: ['/split list', '/split view', '/split status', '/split participant', '/split create'],
  dopo: ['/split [split]', '/split create'],
  note: 'Stato e partecipanti si cambiano dal dettaglio con select e selettore utenti. Nel modulo di creazione l\'evento si sceglie da un elenco invece di scriverne l\'id.',
};

A('split-create-form', 'L\'evento si sceglie da una select (eventi recenti), niente id.', MODAL('🧾 Nuovo split',
  FS('Isola e scheda del bottino', ['Wolf Den · Loot', 'Wolf Den · Bags'], { desc: 'Facoltativa: serve solo per completare lo split', optional: true }),
  F('Valore di mercato', 'Per esempio 48m'),
  F('Riparazioni', 'Per esempio 1,2m', { optional: true }),
  FS('Evento', ['⚔️ ZvZ Wednesday · oggi', '⚔️ Castle Fight · ieri', 'Nessun evento'], { desc: 'I partecipanti arrivano dai suoi iscritti', optional: true }),
  F('Nota', 'Per esempio il boss o l\'oggetto', { optional: true }),
));

A('split-created', 'Si aggiungono i partecipanti subito, dal selettore.', eph(box('ok',
  T(mini('Split #120'), '### ✅ Split #120 creato', '👥 Per ora sei l\'unico partecipante.', '-# OCR dello screenshot, borse e pesi sono sul sito.'),
  USEL('➕ Aggiungi partecipanti…'),
  ROW(b('🧾 Apri lo split'), L('Sito')),
)));

A('split-detail', 'Dettaglio con select stato e selettore partecipanti al posto dei 4 bottoni.', eph(box('brand',
  T(head('Split', '#118'), '## 🧾 ZvZ Wednesday', '### 💰 A testa **1.677.900**', '💰 Totale **48.300.000** · 👥 **23**',
    '-# ⏳ In attesa · creato da kaelthar <t:1796328000:d> · tassa gilda 15% · mercato 6%'),
  SEP,
  SEL('Cambia stato…', [on('⏳ In attesa'), '✅ Completato', '❌ Perso', '↩ Non completato']),
  USEL('➕ Aggiungi partecipanti…'),
  ROW(b('👥 Partecipanti e quote'), L('Sito')),
)));

const splitHead = (state = '⏳ In attesa') => T(head('Split #118', state), '## 🧾 ZvZ Wednesday', '### 💰 A testa **1.677.900**',
  '💰 Totale **48.300.000** · 👥 **23** · 🏝️ Wolf Den · Loot (Martlock)', '-# Tassa gilda 15% · mercato 6% · nota «Boss chest, T8 bags»');

A('split-forum', 'Post nel forum: la quota a testa è il dato principale.', pub(box('brand',
  splitHead(),
  SEP,
  T('**👥 Partecipanti**', `${REK} **nyx** <@222222222222222224> **rek** <@222222222222222226> **garro** <@222222222222222228> **lyra** … e altri 15`),
  SEP,
  ROW(b('👥 Quote'), L('Sito')),
)));

A('split-forum-buffs', 'I buff in un blocco a parte con ✨.', pub(box('brand',
  T(head('Split #118', '⏳ In attesa'), '## 🧾 ZvZ Wednesday', '### 💰 Da dividere **38.591.700**', '💰 Totale **48.300.000** · 👥 **4** · 🏝️ Wolf Den · Loot (Martlock)', '-# Tassa gilda 15% · mercato 6% · nota «Boss chest, T8 bags»'),
  SEP,
  T('**👥 Partecipanti**', `${REK} **nyx** <@222222222222222224> **rek**`),
  T('**✨ Buff**', `${REK} · Caller's Cut +3% · **+289.438**`, '**nyx** · Veteran +2%, Late arrival −5% · **−289.438**'),
  SEP,
  ROW(b('👥 Quote'), L('Sito')),
)));

A.merge('split-forum-empty', 'split-forum', 'Stessa card, con «Ancora nessun partecipante» e il bottone per aggiungerne (solo officer, in privato).');

A('split-forum-lost', 'Perso: grigio, niente quota a testa.', pub(box('off',
  T(head('Split #118', '❌ Perso'), '## 🧾 Nessun evento', '### 💰 Totale **48.300.000**', '👥 **2** · 🏝️ Wolf Den · Loot (Martlock)'),
  SEP,
  T('**👥 Partecipanti**', `${REK} **nyx**`),
  ROW(L('Sito')),
)));

A('split-list', 'Select per aprire e per filtrare lo stato, più «Nuovo».', eph(box('brand',
  T(head('Split'), '## 🧾 Split del bottino · 12'),
  SEP,
  T('`#118` **ZvZ Wednesday** · ⏳ · 💰 38.591.700 · 👥 23 · <t:1796328000:d>', '`#117` **Nessun evento** · ✅ · 💰 38.591.700 · 👥 4 · <t:1796328000:d>'),
  SEP,
  SEL('Apri uno split…', ['#118 · ZvZ Wednesday', '#117 · Nessun evento']),
  SEL('Filtra per stato…', [on('Tutti'), '⏳ In attesa', '✅ Completati', '❌ Persi']),
  ROW(off(b('◀')), off(b('1 / 2')), b('▶'), b('➕ Nuovo split', 'p')),
)));

A('split-participants', 'Aggiungi con il selettore utenti, togli con una select multipla. Paginato invece di «altri 3 sul sito».', eph(box('brand',
  T(mini('Split #118 · ZvZ Wednesday'), '### 👥 Partecipanti · 23'),
  SEP,
  T(`${REK} · ⚖️ 1 · 💰 1.677.900`, '**nyx** · ⚖️ 1 · 💰 1.677.900', '<@222222222222222224> · ⚖️ 1 · 💰 1.677.900', '**rek** · ⚖️ 1 · 💰 1.677.900', '…'),
  SEP,
  USEL('➕ Aggiungi partecipanti…'),
  SEL('➖ Togli partecipanti…', ['nyx', 'rek', 'garro', 'lyra'], true),
  PAGES(1, 2),
)));

A.merge('split-participants-buffs', 'split-participants', 'Stessa lista; chi ha buff ha la riga `✨ Caller\'s Cut +3% · +289.438`.');

A('split-status-done', 'Conferma con il passo successivo.', eph(box('ok',
  T(mini('Split #118'), '### ✅ Split #118 completato', '-# Il post nel forum si aggiorna entro un minuto.'),
  ROW(b('↩ Annulla'), L('Sito')),
)));

// ─── Banca ───────────────────────────────────────────────────────────────────────────────
C.bank = {
  oggi: ['/bank balance', '/bank withdraw', '/bank history', '/bank pending', '/bank approve', '/bank reject'],
  dopo: ['/bank'],
  note: '`/bank` mostra il saldo con **Preleva** e **Movimenti**; lo staff vede anche **Da approvare (14)**. Approva e rifiuta solo dai bottoni.',
};

A('bank-balance', 'Il saldo è il titolo; per lo staff compare anche la coda.', eph(box('brand',
  T(head('Banca'), '## 💰 12.450.000 silver', '### disponibili da prelevare', '⏳ In attesa **2.000.000** · ultimo movimento <t:1796155200:R>'),
  SEP,
  ROW(b('💸 Preleva', 'ok'), b('📜 Movimenti'), b('⏳ Da approvare · 14', 'p')),
)));

A('bank-form', 'Scelta rapida in select, il testo solo per un importo diverso.', MODAL('💸 Prelievo',
  FS('Quanto', [on('Tutto · 12.450.000'), 'Metà · 6.225.000', 'Un altro importo']),
  F('Altro importo', 'Per esempio 2m, 500k', { optional: true }),
));

A('bank-sent', 'Importo nel titolo, la spiegazione sui crediti in piccolo.', eph(box('ok',
  T(mini('Banca'), '### ✅ Richiesta inviata · 1.470.000', '✉️ Ti scriviamo in privato quando lo staff decide.', '-# I crediti si prelevano interi: 1.470.000 è il totale più vicino a 2.000.000.'),
  ROW(b('📜 Movimenti')),
)));

A('bank-no-fit', 'Invece di spiegare, propone le cifre possibili.', eph(box('warn',
  T(mini('Banca'), '### ⚠️ Nessun credito sta in 100.000', 'Il credito più piccolo vale **620.000**.'),
  ROW(b('💸 Preleva 620.000', 'ok'), b('💸 Preleva tutto')),
)));

A('bank-history', 'Icona per tipo e filtro in select.', eph(box('brand',
  T(head('Banca'), '## 📜 I tuoi movimenti'),
  SEP,
  T('<t:1796155200:d> 🧾 Quota split #118 · **+2.000.000** · ⏳ richiesto', '<t:1796155200:d> ↩ Storno · **−200.000** · ✅ disponibile', '<t:1796155200:d> 🛡️ Rimborso regear · **+620.000** · 💸 pagato'),
  SEP,
  SEL('Filtra…', [on('Tutti'), '🧾 Split', '🛡️ Regear', '💸 Prelievi', '↩ Storni']),
  PAGES(1, 3),
)));

A('bank-pending', 'Coda staff paginata in Discord, non «altri 12 sul sito».', eph(box('warn',
  T(head('Banca', 'Da approvare'), '## ⏳ Prelievi in attesa · 14'),
  SEP,
  SEC('**foxy** · 💰 **2.000.000** · <t:1796234400:R>', b('Rivedi')),
  SEC('**ivy** · 💰 **500.000** · <t:1796234400:R>', b('Rivedi')),
  SEP,
  PAGES(1, 7),
)));

A('bank-review', 'Card nel canale transazioni: importo come titolo secondario.', pub(box('warn',
  T(head('Banca', 'Richiesta #482'), `## 💸 Prelievo di ${REK}`, '### 💰 2.000.000 silver', '⏳ Richiesto <t:1796234400:R>'),
  SEP,
  ROW(b('✅ Approva', 'ok'), b('✖ Rifiuta', 'no'), L('Profilo')),
)));

A('bank-approved-card', 'Stessa card, chiusa in verde.', pub(box('ok',
  T(head('Banca', 'Richiesta #482 · Approvata'), `## 💸 Prelievo di ${REK}`, '### 💰 2.000.000 silver', `✅ ${OFFICER} · <t:1796236200:t>`),
)));

A('bank-rejected-card', 'Stessa card, chiusa in grigio.', pub(box('off',
  T(head('Banca', 'Richiesta #482 · Rifiutata'), `## 💸 Prelievo di ${REK}`, '### 💰 2.000.000 silver', `✖ ${OFFICER} · <t:1796236200:t>`),
)));

A('bank-approved-reply', 'Allo staff: «Prossimo» apre la richiesta successiva in coda.', eph(box('ok',
  T(mini('Banca'), '### ✅ Prelievo #482 approvato', `💰 2.000.000 per ${REK}`, '-# ✉️ Ha i messaggi privati chiusi: non è stato avvisato.'),
  ROW(b('⏭️ Prossimo in coda', 'p')),
)));

A('bank-dm-approved', 'DM con il bottone Saldo invece di «usa /bank balance».', pub(box('ok',
  T(head('Banca'), '## ✅ Prelievo approvato', '### 💰 2.000.000 silver', `Approvato da ${OFFICER}.`),
  ROW(b('💰 Saldo')),
)));

A('bank-dm-rejected', 'DM con «Richiedi di nuovo».', pub(box('off',
  T(head('Banca'), '## ✖ Prelievo rifiutato', '### 💰 2.000.000 silver', `Rifiutato da ${OFFICER}: l'importo torna nel tuo saldo.`),
  ROW(b('💸 Richiedi di nuovo')),
)));

A('bank-tx-updated', 'Conferma breve.', eph(box('ok',
  T(mini('Banca'), '### ✅ Movimento #77 aggiornato', 'Ora **+1.500.000** · ✅ disponibile'),
)));

// ─── Regear ──────────────────────────────────────────────────────────────────────────────
C.regear = {
  oggi: ['/regear request', '/regear list', '/regear approve', '/regear reject'],
  dopo: ['/regear'],
  note: '`/regear` apre la richiesta; lo staff vede anche **Da approvare (8)**. Il rifiuto ha i motivi in select.',
};

A('regear-request', 'Morti in select con build e data; le non richiedibili in piccolo.', eph(box('brand',
  T(head('Regear'), '## 🛡️ Richiedi un regear', '### 🎟️ 3 richieste disponibili', '-# 2 settimanali · 1 bonus'),
  SEP,
  SEL('Scegli la morte…', ['💀 3 dic · ZvZ Wednesday · Fallen Keeper', '💀 2 dic · Castle']),
  T('-# Non richiedibili: 3 dic · Outpost (già richiesta) · 3 dic · Ganking (rifiutata)'),
  ROW(L('Un\'altra morte sul sito'), b('⏳ Da approvare · 8', 'p')),
)));

A('regear-request-empty', 'Stesso titolo, con il link alla richiesta manuale.', eph(box('info',
  T(mini('Regear'), '### 🛡️ Nessuna morte negli ultimi 7 giorni', 'Le morti negli eventi con regear compaiono quando la battaglia viene elaborata.'),
  ROW(L('Nuova richiesta sul sito')),
)));

A('regear-requested', 'Conferma.', eph(box('ok',
  T(mini('Regear'), '### ✅ Regear richiesto', '💀 Fallen Keeper · <t:1796328900:d>', '-# ✉️ Ti scriviamo in privato con l\'esito.'),
)));

A('regear-list', 'Una riga per richiesta, paginato.', eph(box('warn',
  T(head('Regear', 'Da approvare'), '## 🛡️ Regear in attesa · 8'),
  SEP,
  SEC('**Foxy** · Fallen Keeper · 💰 **1.410.000**\n💀 <t:1796328900:R> · ZvZ Wednesday', L('Dettaglio')),
  ROW(b('✅ Approva', 'ok'), b('✖ Rifiuta', 'no')),
  SEP,
  SEC('**Ivy** · 💰 **1.410.000**\n💀 <t:1796328900:R> · ZvZ Wednesday', L('Dettaglio')),
  ROW(b('✅ Approva', 'ok'), b('✖ Rifiuta', 'no')),
  SEP,
  PAGES(1, 4),
)));

A('regear-approved-reply', 'Conferma con «Prossimo».', eph(box('ok',
  T(mini('Regear'), '### ✅ Regear approvato', `💰 1.410.000 a ${REK}, in banca`, '-# ✉️ Avvisato in privato'),
  ROW(b('⏭️ Prossimo', 'p')),
)));

A('regear-rejected-reply', 'Conferma con «Prossimo».', eph(box('ok',
  T(mini('Regear'), '### ✅ Regear #31 rifiutato', '**Foxy** riceve il motivo in privato.'),
  ROW(b('⏭️ Prossimo', 'p')),
)));

A('regear-reject-form', 'Motivi frequenti in select, dettagli facoltativi.', MODAL('✖ Rifiuta il regear #31',
  FS('Motivo', ['Non era nella comp', 'Build sbagliata', 'Morte fuori evento', 'Altro']),
  F('Dettagli', 'Il membro lo legge', { optional: true, para: true }),
));

A('regear-dm-approved', 'DM con il bottone Preleva invece del comando.', pub(box('ok',
  T(head('Regear'), '## ✅ Regear approvato', '### 💰 1.410.000 nel tuo saldo', '💀 Fallen Keeper · <t:1796328900:d>'),
  ROW(b('💸 Preleva', 'ok')),
)));

A('regear-dm-rejected', 'DM con il bottone per aprire un ticket.', pub(box('off',
  T(head('Regear'), '## ✖ Regear rifiutato', '### 📝 «Not in the comp»', '💀 Fallen Keeper · <t:1796328900:d>'),
  ROW(b('🎫 Apri un ticket')),
)));

// ─── Membri e /me ────────────────────────────────────────────────────────────────────────
C.users = {
  oggi: ['/me profile', '/me balance', '/me rank', '/me events', '/me vod', '/member view', '/member roles add', '/member roles remove',
    '/member block', '/member unblock', '/member weapons certify'],
  dopo: ['/me', '/member [utente]', 'Apps › Membro'],
  note: '`/me` è un pannello con bottoni Banca · XP · Eventi · VOD. `/member` apre la scheda; ruoli (una select multipla), armi, warn e blocco sono bottoni.',
};

A('users-me-profile', 'Il pannello `/me`: ogni riga ha il suo bottone.', eph(box('brand',
  T(head('Profilo'), '## 🧑 Nyx', '### NyxAO · Officer'),
  SEP,
  T('💰 **12.450.000** silver · ⏳ 500.000 in attesa', '📈 Livello **14** · #6', '🗓️ ZvZ Wednesday <t:1796241600:R>', '⚠️ Nessun warn'),
  SEP,
  ROW(b('💸 Preleva', 'ok'), b('📈 XP'), b('🗓️ Eventi'), b('🎬 VOD')),
  ROW(L('Profilo sul sito')),
)));

A('users-me-profile-bare', 'Senza personaggio: il primo bottone è «Collega».', eph(box('brand',
  T(head('Profilo'), '## 🧑 Nyx', '### Nessun personaggio collegato'),
  SEP,
  T('📈 Nessuna stagione attiva', '🗓️ Nessun evento a cui sei iscritto'),
  SEP,
  ROW(b('🔗 Collega personaggio', 'p'), b('🗓️ Eventi')),
)));

A.merge('users-me-balance', 'bank-balance', '`/me` → Banca e `/bank` mostrano lo stesso messaggio.');

A('users-me-balance-empty', 'Preleva disattivato, Movimenti resta.', eph(box('brand',
  T(head('Banca'), '## 💰 0 silver', '### niente da prelevare'),
  ROW(off(b('💸 Preleva')), b('📜 Movimenti')),
)));

A('users-me-events', 'Lascia accanto a ogni evento, iscrizione agli altri da select.', eph(box('brand',
  T(head('Eventi'), '## 🗓️ I tuoi eventi', '### ⏳ Prossimo: **ZvZ Wednesday** <t:1796241600:R>', '✅ Presenze **72%** · 🔥 serie di **4**'),
  SEP,
  SEC('⚔️ **ZvZ Wednesday** · <t:1796241600:f>', b('❌ Lascia', 'no')),
  SEC('⚔️ **Faction \\*\\*raid\\*\\*** · <t:1796410800:f>', b('❌ Lascia', 'no')),
  SEP,
  SEL('Iscriviti a un altro evento…', ['⚔️ Castle Fight · ven 21:00', '📣 CTA Outpost · sab 20:00']),
)));

A('users-me-events-none', 'Invece di «usa /event join», la select degli eventi.', eph(box('brand',
  T(head('Eventi'), '## 🗓️ I tuoi eventi', '### Non sei iscritto a niente', '✅ Presenze **0%** · 🔥 serie di **0**'),
  SEL('Iscriviti a un evento…', ['⚔️ Castle Fight · ven 21:00', '📣 CTA Outpost · sab 20:00']),
)));

A('users-me-vod', 'Bottone per inviarne una nuova.', eph(box('brand',
  T(head('VOD'), '## 🎬 Le tue VOD · 2'),
  SEP,
  T('<t:1795600800:d> · <https://twitch.tv/videos/1>', '<t:1795168800:d> · <https://youtu.be/abc>'),
  ROW(b('➕ Invia una VOD', 'p')),
)));

A('users-me-vod-empty', 'Bottone invece di «usa /event vod nel thread».', eph(box('info',
  T(mini('VOD'), '### 🎬 Ancora nessuna VOD'),
  ROW(b('➕ Invia una VOD', 'p')),
)));

A.add('users-vod-form', 'users', 'Nuovo modulo: l\'evento si sceglie da select, funziona anche fuori dal thread.', MODAL('🎬 Invia una VOD',
  FS('Evento', ['⚔️ ZvZ Wednesday · 3 dic', '⚔️ Castle Fight · 2 dic']),
  F('Link del video', 'https://…'),
));

A('users-card', 'Scheda membro: Ruoli, Armi, Warn, Blocca come bottoni; niente «per i warn usa…».', eph(box('brand',
  T(head('Membro'), `## 🧑 ${REK}`, '### RekAO · Member', '⚠️ Warn **2/3** · 📈 livello 9 · 💰 340.000'),
  SEP,
  ROW(b('🎭 Ruoli'), b('🗡️ Armi'), b('⚠️ Warn'), b('🔒 Blocca', 'no')),
  ROW(L('Sito')),
)));

A('users-card-blocked', 'Bloccato: grigio, Sblocca in verde.', eph(box('off',
  T(head('Membro', 'Bloccato'), `## 🔒 ${REK}`, '### Nessun personaggio · Member', '🔒 Da Kaelthar <t:1793491200:R> · «spam in #loot»'),
  SEP,
  ROW(b('🎭 Ruoli'), b('🔓 Sblocca', 'ok'), L('Sito')),
)));

A('users-blocked', 'Annulla subito invece di «usa /member unblock».', eph(box('ok',
  T(mini('Membro'), `### 🔒 ${REK} è bloccato`),
  ROW(b('↩ Annulla')),
)));

A('users-unblocked', 'Conferma con ritorno alla scheda.', eph(box('ok',
  T(mini('Membro'), `### 🔓 ${REK} è sbloccato`, 'Può di nuovo usare il gestionale.'),
  ROW(b('🧑 Scheda')),
)));

A('users-roles-set', 'Una sola select multipla per aggiungere e togliere.', eph(box('brand',
  T(mini('Membro · Ruoli'), `### 🎭 Ruoli di ${REK}`, '🔒 **Staff** · automatico'),
  SEL('Ruoli…', ['Officer', 'Bank', on('Member')], true),
  T('-# Cambia anche il ruolo Discord collegato.'),
)));

A.merge('users-roles-add', 'users-roles-set', 'Aggiungere un ruolo è spuntarlo nella select multipla.');
A.merge('users-roles-remove', 'users-roles-set', 'Togliere un ruolo è toglierne la spunta.');
A.merge('users-roles-nothing-to-add', 'users-roles-set', 'La select mostra semplicemente tutto spuntato.');

A('users-roles-changed', 'Dopo il salvataggio: cosa è cambiato, select ancora aperta.', eph(box('brand',
  T(mini('Membro · Ruoli'), `### 🎭 Ruoli di ${REK}`, '➕ **Officer** · ➖ **Bank**', '🔒 **Staff** · automatico'),
  SEL('Ruoli…', [on('Officer'), 'Bank', on('Member')], true),
)));

A('users-weapons', 'Stato dell\'arma nell\'opzione.', eph(box('brand',
  T(mini('Membro · Armi'), `### 🗡️ Armi di ${REK}`, '📋 **2** dichiarate · ✅ **1** certificata'),
  SEL('Arma…', ['✅ Hallowfall', '📋 Polehammer', '🔒 Cursed Staff']),
)));

A('users-weapons-picked', 'Certificazione con due bottoni invece della seconda select.', eph(box('brand',
  T(mini('Membro · Armi'), `### 🗡️ Armi di ${REK}`, '📋 **2** dichiarate · ✅ **1** certificata'),
  SEL('Arma…', [on('✅ Hallowfall'), '📋 Polehammer', '🔒 Cursed Staff']),
  T('**Hallowfall** · livello Base · ✅ certificata da Kaelthar'),
  ROW(b('✅ Certificata', 'ok'), b('✖ Non certificata', 'no')),
)));

A('users-weapons-locked', 'Arma non dichiarata: link diretto.', eph(box('brand',
  T(mini('Membro · Armi'), `### 🗡️ Armi di ${REK}`, '📋 **2** dichiarate · ✅ **1** certificata'),
  SEL('Arma…', ['✅ Hallowfall', '📋 Polehammer', on('🔒 Cursed Staff')]),
  T('🔒 **Cursed Staff** · mai dichiarata: si certifica dal sito'),
  ROW(L('Certifica sul sito')),
)));

// ─── XP e traguardi ──────────────────────────────────────────────────────────────────────
C.progression = {
  oggi: ['/xp adjust', '/rank', '/leaderboard'],
  dopo: ['/xp adjust', '/leaderboard'],
  note: '`/rank` diventa il bottone XP di `/me`. `/xp adjust` resta per gli officer, con Annulla dopo la modifica.',
};

A('progression-achievement', 'Traguardo con il nome in evidenza.', pub(box('brand',
  T(head('Traguardo'), '## 👑 Champion', `### ${OFFICER} l'ha ottenuto`, 'Finished a season first on the XP leaderboard.', '-# Tier 3 · posseduto dall\'1,3% dei membri'),
)));

A('progression-achievement-plain', 'Stessa forma.', pub(box('brand',
  T(head('Traguardo'), '## 🏅 Officer of the Season', '### **Foxy** l\'ha ottenuto'),
)));

const adjusted = (title, reason) => eph(box('ok',
  T(mini('XP · <@333333333333333333>'), `### ✅ ${title}`, `📝 «${reason}»`, '📈 Ora livello **11** · 5200 XP'),
  ROW(b('↩ Annulla', 'no'), b('📈 Scheda XP')),
));
A('progression-adjusted-add', 'Le 5 conferme hanno la stessa forma, con Annulla.', adjusted('+500 XP', 'ZvZ organisation'));
A('progression-adjusted-remove', null, adjusted('−1200 XP', 'double count'));
A('progression-adjusted-set', null, adjusted('XP impostati a 5200', 'fix'));
A('progression-adjusted-level', null, adjusted('Livello impostato a 11', 'fix'));
A('progression-adjusted-multiplier', null, eph(box('ok',
  T(mini('XP · <@333333333333333333>'), '### ✅ Moltiplicatore ×1,5', '⏳ Fino a <t:1798675200:R> · 📝 «event bonus»', '📈 Ora livello **11** · 5200 XP'),
  ROW(b('↩ Annulla', 'no'), b('📈 Scheda XP')),
)));

A('progression-board', 'La tua riga in fondo, «Vai alla mia posizione».', eph(box('brand',
  T(head('Classifica', 'Stagione Winter'), '## 🏆 Classifica'),
  SEP,
  T('🥇 **Kaelthar** · lv 18 · 14.200 XP', '🥈 **Ombra** · lv 17 · 13.050 XP', '🥉 **Arden** · lv 16 · 11.900 XP', '`4` **Liria** · lv 15 · 10.300 XP', '`5` **Foxy** · lv 15 · 10.020 XP'),
  SEP,
  T('👉 `6` **Tu** · lv 14 · 8420 XP'),
  ROW(off(b('◀')), off(b('1 / 9')), b('▶'), b('📍 La mia posizione')),
)));

A.merge('progression-board-on-page', 'progression-board', 'Quando sei nella pagina, la tua riga è evidenziata con 👉 al suo posto.');

A('progression-board-empty', 'Vuota.', eph(box('info', T(mini('Classifica'), '### 🏆 Ancora nessun XP', 'Nessuno ha guadagnato XP in questa stagione.'))));

A('progression-invalid', 'Il range nel testo, bottone per correggere.', eph(box('warn',
  T(mini('XP'), '### ⚠️ Moltiplicatore fuori range', 'Va da **0** a **5**.'),
  ROW(b('✏️ Correggi', 'p')),
)));

A('progression-rank', 'Livello e posizione nel titolo secondario.', eph(box('brand',
  T(head('Stagione Winter'), `## 📈 ${OFFICER}`, '### Livello 14 · #6 su 84', '`██████████░░` 8420 / 10.000 XP', '-# Moltiplicatore ×1,2 · 1580 XP al livello 15'),
  ROW(b('🏆 Classifica'), b('🧑 Profilo')),
)));

A('progression-rank-ahead', 'Prossimo grado e ricompensa sotto un divisore.', eph(box('brand',
  T(head('Stagione Winter'), `## 📈 ${OFFICER}`, '### Livello 14 · #6 su 84', '`██████████░░` 8420 / 10.000 XP', '-# Moltiplicatore ×1,2 · 1580 XP al livello 15'),
  SEP,
  T('🎖️ Prossimo grado **Veteran** · livello 16 · mancano 3580 XP', '🎁 Prossima ricompensa **Wolf Rider title** · livello 15'),
  ROW(b('🏆 Classifica'), b('🧑 Profilo')),
)));

A('progression-rank-top', 'Livello massimo.', eph(box('brand',
  T(head('Stagione Winter'), `## 📈 ${OFFICER}`, '### 👑 Livello 30 · #1', '`████████████` 120.000 XP · livello massimo'),
  ROW(b('🏆 Classifica')),
)));

A('progression-rank-no-season', 'Vuota.', eph(box('info', T(mini('XP'), '### 📈 Nessuna stagione attiva', 'Quando gli admin aprono una stagione, qui compaiono XP e livelli.'))));

// ─── Giveaway ────────────────────────────────────────────────────────────────────────────
C.giveaways = {
  oggi: ['/giveaway create', '/giveaway list', '/giveaway draw', '/giveaway cancel'],
  dopo: ['/giveaway'],
  note: '`/giveaway` apre la lista; gli officer vedono **Nuovo**. Estrai e Annulla stanno nel ⋯ della scheda.',
};

const prizes = T('**Premi**', '🎒 Elder\'s Bag — T8 · Eccellente ×1', '💰 2.000.000 silver in banca', '🛡️ 3 richieste di regear');

A('giveaways-card-announced', 'Estrazione come titolo secondario, premi con icone.', pub(box('brand',
  T(head('Giveaway'), '<@&600000000000000009>', '## 🎁 Set T8 da ZvZ', '### 🕒 Estrazione <t:1796587200:F>', '⏳ <t:1796587200:R> · 👥 **4** partecipanti', '-# Per chi c\'era a tutte le ZvZ di novembre'),
  SEP, prizes, SEP,
  ROW(b('🎉 Partecipa', 'ok'), b('Ritirati', 'no'), b('⋯')),
  T('-# Organizza Officer · giveaway #12'),
)));

A('giveaways-card-cancelled', 'Chiusa: grigia e senza bottoni disattivati.', pub(box('off',
  T(head('Giveaway', 'Annullato'), '## 🎁 Set T8 da ZvZ', '### ✖ Annullato', '👥 **4** partecipanti'),
  T('-# Organizza Officer · giveaway #12'),
)));

A('giveaways-card-drawn', 'Il vincitore è il titolo secondario.', pub(box('ok',
  T(head('Giveaway', 'Estratto'), '## 🎁 Set T8 da ZvZ', `### 🎉 Ha vinto ${REK}`, '👥 Estratto tra **4** partecipanti'),
  SEP, prizes,
  T('-# Organizza Officer · giveaway #12'),
)));

A('giveaways-card-empty', 'Chiusa senza partecipanti.', pub(box('warn',
  T(head('Giveaway', 'Chiuso'), '## 🎁 Set T8 da ZvZ', '### 😶 Nessun partecipante'),
  T('-# Organizza Officer · giveaway #12'),
)));

A('giveaways-created', 'Conferma con il link per aggiungere oggetti.', eph(box('ok',
  T(mini('Giveaway'), '### ✅ Giveaway creato', '🎁 **Set T8 da ZvZ** · estrazione <t:1796587200:F>', '-# La scheda compare in <#500000000000000020> entro un minuto.'),
  ROW(L('🎒 Aggiungi oggetti sul sito')),
)));

A('giveaways-drawn', 'Conferma.', eph(box('ok', T(mini('Giveaway'), `### 🎉 Ha vinto ${REK}`, '🎁 **Set T8 da ZvZ** · l\'annuncio esce entro un minuto.'))));

A('giveaways-form', 'Invariato (Discord permette 5 campi).', MODAL('🎁 Nuovo giveaway',
  F('Premio', 'Diventa il titolo della scheda'),
  F('Estrazione', '2g, 3h30m, sab 21:00 o 24/12 21:00'),
  F('Argento', 'Accreditato al vincitore in banca', { optional: true }),
  F('Richieste di regear', 'Si aggiungono a quelle del vincitore', { optional: true }),
  F('Descrizione', '', { optional: true, para: true }),
));

A('giveaways-invalid-when', 'Correggi riapre il modulo con i campi già compilati.', eph(box('warn',
  T(mini('Giveaway'), '### ⚠️ Non capisco «presto»', 'Esempi: `2g` · `3h30m` · `sab 21:00` · `24/12 21:00`'),
  ROW(b('✏️ Correggi', 'p')),
)));

A('giveaways-list-empty', 'Gli officer vedono anche Nuovo.', eph(box('info',
  T(mini('Giveaway'), '### 🎁 Nessun giveaway aperto', 'Quando un officer ne crea uno, compare nel canale dei giveaway.'),
  ROW(b('➕ Nuovo giveaway', 'p')),
)));

A('giveaways-list', 'Una riga per giveaway con il link alla scheda, paginato.', eph(box('brand',
  T(head('Giveaway'), '## 🎁 12 giveaway aperti'),
  SEP,
  SEC('**Set T8 da ZvZ**\n⏳ <t:1796587200:R> · 👥 4', L('Scheda')),
  SEC('**Mount**\n⏳ <t:1796587200:R> · 👥 1', L('Scheda')),
  SEP,
  ROW(off(b('◀')), off(b('1 / 6')), b('▶'), b('➕ Nuovo', 'p')),
)));

A('giveaways-menu', 'Menu ⋯ con i colori dell\'azione.', eph(box('brand',
  T(mini('Giveaway'), '### ⋯ Gestisci Set T8 da ZvZ', '-# Estrai sceglie subito il vincitore; Annulla chiude senza vincitori.'),
  ROW(b('🎲 Estrai ora', 'ok'), b('✖ Annulla giveaway', 'no'), L('Sito')),
)));

A('giveaways-winner', 'Annuncio del vincitore con ping.', pub(box('ok',
  T(head('Giveaway'), REK, `## 🎉 Ha vinto ${REK}`, '### 🎁 Set T8 da ZvZ', '👥 Estratto tra 4 partecipanti', '-# Per il ritiro contatta Officer'),
)));

// ─── Battaglie ───────────────────────────────────────────────────────────────────────────
C.battles = {
  oggi: ['/battle list', '/battle view', '/battle scout'],
  dopo: ['/battle [id]'],
  note: 'Senza id apre la lista con filtro; con id apre il report. Scout è il bottone del report.',
};

const bars = '```\nIron Wolves    ████████████  42\nNebbia         █████░░░░░░░  17\nIron Pact of … ███░░░░░░░░░   9\n```';

A('battle-announcement', 'Esito come titolo, data e durata sotto.', pub(box('brand',
  T(head('Battaglia', '#1234567'), '## 🏆 Vittoria', `### 🕒 <t:${DAY}:f> · ⏱️ 18 min`, '👥 **64** giocatori · 🛡️ **4** gilde', bars, '⚔️ Fama **12,4 M** · 💀 Morti **6**'),
  SEP,
  ROW(L('📊 Dettaglio'), b('🔎 Scout')),
)));

A('battle-list', 'Filtro esito in select.', eph(box('brand',
  T(head('Battaglie'), '## ⚔️ Battaglie recenti'),
  SEP,
  SEC(`🏆 **#1234567** · <t:${DAY}:f>\n⚔️ 42 · 💀 6 · 👥 64`, b('Apri')),
  SEC(`⚖️ **#1234500** · <t:${DAY}:f>\n⚔️ 77 · 👥 64`, b('Apri')),
  SEP,
  SEL('Filtra…', [on('Tutte'), '🏆 Vittorie', '💀 Sconfitte', '🗓️ Solo eventi']),
  PAGES(1, 6),
)));

A('battle-list-empty', 'Vuota.', eph(box('info', T(mini('Battaglie'), '### ⚔️ Ancora nessuna battaglia', 'Compaiono qui dopo che il sito le ha sincronizzate.'))));

A('battle-report-alliance', 'Stessa forma del report.', eph(box('brand',
  T(head('Battaglia', '#1234567'), '## ❔ Esito sconosciuto', `### 🕒 <t:${DAY}:f>`, '👥 **64** giocatori · 🛡️ **2** gilde', '```\nNebbia         ████████████  17\nIron Pact of … ██████░░░░░░   9\n```', '⚔️ Fama **19,3 M** · uccisioni **77**'),
  SEP,
  ROW(L('📊 Dettaglio'), b('🔎 Scout')),
)));

A('battle-report-detail', 'MVP e evento collegato nelle righe con icona.', eph(box('brand',
  T(head('Battaglia', '#1234567'), '## 💀 Sconfitta', `### 🕒 <t:${DAY}:f> · ⏱️ 1 h 42 min`, '🗓️ **ZvZ Wednesday** · 👥 **64** · 🛡️ **4** gilde', bars, '⚔️ Fama **12,4 M** · 💀 Morti **6** · 🌟 MVP **Kaelthar**'),
  SEP,
  ROW(L('📊 Dettaglio'), b('🔎 Scout')),
)));

A('battle-scout-missing', 'Riprova come bottone.', eph(box('info',
  T(mini('Intel'), '### ⏳ Battaglia #9 non ancora salvata', 'Riprova tra qualche minuto.'),
  ROW(b('🔁 Riprova')),
)));

A('battle-scout-none', 'Breve.', eph(box('info', T(mini('Intel'), '### 🤝 Niente da registrare', 'Nella battaglia #9 tutte le gilde erano dalla nostra parte.'))));

A('battle-scouted', 'Icona per esito, select per aprire una comp.', eph(box('ok',
  T(mini('Intel'), '### ✅ Battaglia #1234567 · 3 comp', '🆕 **Nebbia ZvZ** · Nebbia · zvz · 👥 20', '🔗 **Pact Clap** · Iron Pact · small · unita a uno scout', '♻️ **Pact Clap** · già registrata'),
  SEL('Apri una comp…', ['Nebbia ZvZ', 'Pact Clap']),
)));

// ─── Intel ───────────────────────────────────────────────────────────────────────────────
C.intel = {
  oggi: ['/intel report', '/intel player'],
  dopo: ['/intel [utente]'],
  note: 'Senza utente: report della gilda. Il periodo si cambia con una select.',
};

A('intel-player', 'Statistiche su tre righe con icone, periodo in select.', eph(box('brand',
  T(head('Intel'), '## 📊 Kaelthar', '### 🕒 <t:1793577600:d> – <t:1796169600:d>', '⚔️ Scontri **4** · 🏆 **3** · 💀 **1** · **75%**', '🎯 K/D **7,5** · uccisioni 30 · morti 4 · fama **9,1 M**', '-# ✅ Iscrizioni 6 · presenza 86% · 💰 perso 1.500.000 · 🔥 2 di fila'),
  SEP,
  T('**Scontri recenti**', `🏆 <t:${DAY}:d> · Nebbia · 42–6`, `💀 <t:${DAY}:d> · sconosciuto · 42–6`),
  SEL('Periodo…', ['7 giorni', on('30 giorni'), 'Stagione']),
  ROW(L('Scheda')),
)));

A('intel-player-unlinked', 'Gli officer possono collegare il personaggio da qui.', eph(box('brand',
  T(head('Intel'), '## 📊 kael', '### 🕒 <t:1793577600:d> – <t:1796169600:d>', '⚔️ Scontri **4** · 🏆 **3** · 💀 **1** · **75%**', '-# ⚠️ Nessun personaggio collegato: gli scontri non vengono contati'),
  ROW(b('🔗 Collega personaggio', 'p'), L('Scheda')),
)));

A('intel-report', 'Minacce apribili dalla select.', eph(box('brand',
  T(head('Intel'), '## 📊 Report della gilda', '### 🕒 <t:1793577600:d> – <t:1796169600:d>', '⚔️ Scontri **4** · 🏆 **3** · 💀 **1** · **75%**', '🎯 K/D **2** · fama **45,2 M** · 📈 IP **1320** vs **1291**', '-# 💀 Morti 60 · 💰 perso 12.000.000 · 🔥 2 di fila'),
  SEP,
  T('**⚠️ Minacce principali**', `**Nebbia ZvZ** (Nebbia) · 3–1 · ultima <t:${DAY}:d>`, `**Ash** (Nebbia) · 3–1 · ultima <t:${DAY}:d>`, `-# 🏆 Miglior scontro <t:${DAY}:d> contro Nebbia · 42–6`),
  SEL('Periodo…', ['7 giorni', on('30 giorni'), 'Stagione']),
  SEL('Apri una minaccia…', ['Nebbia ZvZ', 'Ash']),
)));

A('intel-report-empty', 'Il periodo si può allargare subito.', eph(box('info',
  T(mini('Intel'), '### 📊 Nessuno scontro negli ultimi 30 giorni'),
  SEL('Periodo…', ['7 giorni', on('30 giorni'), 'Stagione']),
)));

A('intel-not-member', 'Breve.', eph(box('warn', T(mini('Intel'), `### ⚠️ ${REK} non è in questo server`))));

// ─── Build e comp ────────────────────────────────────────────────────────────────────────
C.comps = {
  oggi: ['/build view', '/comp view'],
  dopo: ['/build', '/comp'],
  note: 'Tolgo il sottocomando `view`. Quando il nome è ambiguo o sbagliato rispondo con una select, non con un elenco da ricopiare.',
};

A('comps-build-many', 'Select al posto dell\'elenco da ricopiare.', eph(box('warn',
  T(mini('Build'), '### 🔎 17 build corrispondono', 'Scegli quella giusta:'),
  SEL('Build…', ['Fire ZvZ Player0', 'Fire ZvZ Player1', 'Fire ZvZ Player2', 'Fire ZvZ Player3', '… altre 13']),
)));

A('comps-build-not-found', 'Suggerimenti in select.', eph(box('warn',
  T(mini('Build'), '### 🔎 Build non trovata', 'Forse cercavi:'),
  SEL('Build…', ['Hallowfall Healer Nyx', 'Hallowfall ZvZ Kael']),
)));

A('comps-build', 'Ruolo e categoria nel titolo secondario; «Versione testo» sostituisce il messaggio a parte.', eph(box('brand',
  T(head('Build'), '## 🧩 Hallowfall', '### 💚 Healer · ZvZ', '-# Creata da Nyx'),
  GAL('Immagine della build'),
  ROW(b('📋 Versione testo'), L('Sito')),
)));

A('comps-build-text', 'Versione testo: slot con icona.', eph(box('brand',
  T(head('Build'), '## 🧩 Hallowfall', '### 💚 Healer', '🗡️ **Arma** Blight Staff', '📖 **Mano secondaria** Sacred \\*\\*Scepter\\*\\*', '-# Creata da Nyx'),
  ROW(b('🖼️ Immagine'), L('Sito')),
)));

A('comps-comp', 'Le build della comp si aprono dalla select.', eph(box('brand',
  T(head('Comp'), '## 🧩 Brawl 20', '### 👥 20 giocatori · ZvZ', '🛡️ 4 · 💚 4 · ⚔️ 10 · ✨ 2'),
  SEP,
  T('🛡️ **Tank** Hand of Justice ×2, Grailseeker ×2', '💚 **Healer** Hallowfall ×4', '⚔️ **DPS** Spirithunter ×10', '✨ **Support** Oathkeepers ×2'),
  SEL('Apri una build…', ['Hand of Justice', 'Grailseeker', 'Hallowfall', 'Spirithunter', 'Oathkeepers']),
  T('-# Creata da Kaelthar'),
)));

A('comps-comp-empty', 'Vuota, con il link per aggiungere.', eph(box('brand',
  T(head('Comp'), '## 🧩 Brawl 20', '### Nessuna build', '-# Creata da Kaelthar'),
  ROW(L('Aggiungi build sul sito')),
)));

// ─── Albion ──────────────────────────────────────────────────────────────────────────────
C.albion = {
  oggi: ['/albion register', '/albion link', '/albion unlink', '/albion player', '/albion roster'],
  dopo: ['/albion link', '/albion player', '/albion roster'],
  note: '`register` e `link` diventano uno solo (con `utente:` per gli officer). Scollega diventa un bottone. Nomi ambigui o sbagliati → select di personaggi.',
};

A('albion-ambiguous', 'Select dei personaggi trovati.', eph(box('warn',
  T(mini('Albion'), '### 🔎 Più personaggi si chiamano «Rek»', 'Scegli il tuo:'),
  SEL('Personaggio…', ['Rek · Iron Wolves', 'Rek · Nebbia', 'Rek · senza gilda']),
)));

A('albion-linked', 'Conferma con il passo successivo: gli eventi.', eph(box('ok',
  T(mini('Albion'), '### ✅ Personaggio collegato', '🧑 **RekAO** · 🛡️ Iron Wolves · 🤝 IRON', 'Ora puoi iscriverti agli eventi.'),
  ROW(b('🗓️ Prossimi eventi', 'p'), b('✖ Scollega', 'no')),
)));

A('albion-linked-already', 'Già collegato: bottoni per cambiare o scollegare.', eph(box('ok',
  T(mini('Albion'), '### ✅ Già collegato', '🧑 **RekAO** · 🛡️ Iron Wolves', '-# Non è cambiato niente.'),
  ROW(b('🔁 Cambia personaggio'), b('✖ Scollega', 'no')),
)));

A('albion-linked-for', 'Per l\'officer: torna alla scheda.', eph(box('ok',
  T(mini('Albion'), `### ✅ Collegato a ${REK}`, '🧑 **RekAO** · senza gilda', 'Ora può iscriversi agli eventi.'),
  ROW(b('🧑 Scheda membro')),
)));

A('albion-not-found', 'Nomi simili in select, oppure nuova ricerca.', eph(box('warn',
  T(mini('Albion'), '### 🔎 Nessun personaggio «Rek»', 'Forse cercavi:'),
  SEL('Personaggio…', ['RekAO', 'Rekkr', 'Reki']),
  ROW(b('🔁 Cerca un altro nome')),
)));

A('albion-player', 'Gilda e alleanza nel titolo secondario, altri risultati in select.', eph(box('brand',
  T(head('Albion'), '## 🧑 KillerFox', '### 🛡️ Nebbia · 🤝 FOG', '⚔️ Kill **48,2 M** · 💀 Death **12,1 M** · 📈 **3,98**', '-# PvE 3,4 M · raccolta 820 k · crafting 0'),
  SEP,
  ROW(L('📊 Scheda intel')),
  SEL('Altri risultati…', ['KillerFox2']),
)));

A('albion-player-basic', 'Stessa forma senza statistiche.', eph(box('brand',
  T(head('Albion'), '## 🧑 KillerFox', '### Senza gilda', '-# Albion non ha mandato le statistiche · la ricerca non risponde, cercato solo nel roster'),
  SEL('Altri risultati…', ['KillerFox2']),
)));

A('albion-roster', 'Select per aprire un membro e per ordinare.', eph(box('brand',
  T(head('Roster'), '## 🛡️ Iron Wolves', '### 👥 84 membri'),
  SEP,
  T('**Kaelthar** · ⚔️ 14,2 M', '**NyxAO** · ⚔️ 58,9 k', '**Vexa** · —'),
  SEP,
  SEL('Apri un membro…', ['Kaelthar', 'NyxAO', 'Vexa']),
  SEL('Ordina per…', [on('Kill fame'), 'Nome']),
  PAGES(1, 5),
)));

A('albion-roster-empty', 'Nuova ricerca come bottone.', eph(box('info',
  T(mini('Roster'), '### 🔎 Nessuno trovato', 'Nessun membro della gilda corrisponde alla ricerca.'),
  ROW(b('🔁 Nuova ricerca')),
)));

A('albion-taken', 'Bottone per chiedere a un officer (apre un ticket).', eph(box('warn',
  T(mini('Albion'), '### 🔒 Personaggio già collegato', 'È collegato a un altro account.'),
  ROW(b('🎫 Chiedi a un officer')),
)));

A('albion-unlinked', 'Collega subito un altro personaggio.', eph(box('ok',
  T(mini('Albion'), '### ✅ Personaggio scollegato'),
  ROW(b('🔗 Collega un personaggio', 'p')),
)));

// ─── Candidature e ticket ────────────────────────────────────────────────────────────────
C.applications = {
  oggi: ['/admin applications panel', '/admin applications open', '/admin applications close'],
  dopo: ['/admin applications'],
  note: 'Un pannello admin con Apri/Chiudi e Ripubblica, canale scelto con il selettore canali.',
};

A.add('applications-admin', 'applications', 'Nuovo pannello: sostituisce i tre sottocomandi.', eph(box('brand',
  T(mini('Reclutamento · Admin'), '### 🛡️ Candidature', '🟢 **Aperte** · pannello in <#500000000000000001>'),
  ROW(b('🔴 Chiudi candidature', 'no'), b('📌 Ripubblica pannello')),
  CSEL('Sposta il pannello in…'),
)));

A('applications-panel-open', 'Stato come titolo secondario, Candidati in verde.', pub(box('brand',
  T(head('Reclutamento'), '## 🛡️ Entra in Iron Wolves', '### 🟢 Candidature aperte', 'Candidati per entrare in gilda, o apri un ticket se ti serve lo staff.'),
  SEP,
  ROW(b('📝 Candidati', 'ok'), b('🎫 Apri un ticket')),
)));

A('applications-panel-closed', 'Chiuse: il bottone resta visibile ma spento.', pub(box('brand',
  T(head('Reclutamento'), '## 🛡️ Entra in Iron Wolves', '### 🔴 Candidature chiuse', 'Ti serve lo staff? Apri un ticket.'),
  SEP,
  ROW(off(b('📝 Candidati')), b('🎫 Apri un ticket')),
)));

A('applications-form', 'Aggiungo il ruolo principale in select (facoltativo).', MODAL('📝 Candidatura a Iron Wolves',
  F('Nome del personaggio', 'Esattamente come è scritto in gioco'),
  FS('Ruolo principale', ['🛡️ Tank', '💚 Healer', '⚔️ DPS', '✨ Support'], { optional: true }),
));

A('applications-welcome', 'Benvenuto con personaggio nel titolo secondario.', pub(box('brand',
  T(head('Candidatura', '#8'), '<@&600000000000000001>', `## 👋 Benvenuto ${REK}`, '### 🧑 NuovoAO · collegato', 'Un officer ti risponde qui, di solito entro un paio di giorni.'),
  SEP,
  ROW(b('⚖️ Gestisci', 'p'), b('✖ Chiudi', 'no')),
)));

A('applications-welcome-reopened', 'Riaperta.', pub(box('brand',
  T(head('Candidatura', '#8'), `## 👋 Bentornato ${REK}`, '### 🔁 Candidatura riaperta', 'La conversazione precedente è qui sopra.'),
  SEP,
  ROW(b('⚖️ Gestisci', 'p'), b('✖ Chiudi', 'no')),
)));

A('applications-manage', 'Esiti con colori.', eph(box('brand',
  T(mini('Candidatura #8'), '### ⚖️ Decidi l\'esito', 'Il candidato lo legge nel thread, poi il thread si archivia.', '-# Inviata <t:1796148000:R>'),
  ROW(b('✅ Accetta', 'ok'), b('🟡 In prova', 'p'), b('✖ Rifiuta', 'no')),
)));

const result = (color, title, line) => pub(box(color, T(head('Candidatura', '#8'), `## ${title}`, line, `-# Ha deciso ${OFFICER} · il thread viene archiviato`)));
A('applications-result-accepted', 'Esiti: stessa forma, cambia icona e colore.', result('ok', '✅ Accettata', `🧑 ${REK} entra come <@&600000000000000002>`));
A('applications-result-trial', null, result('ok', '🟡 Accettata in prova', `🧑 ${REK} entra come <@&600000000000000002> fino a <t:1797292800:D>`));
A('applications-result-declined', null, result('off', '✖ Rifiutata', `🧑 ${REK}`));
A('applications-result-closed', null, result('info', '🗂️ Chiusa', `🧑 ${REK}`));

A('applications-archive', 'Riga d\'archivio.', pub(box('off',
  T(head('Candidature', '#8'), '### 🟡 Accettata in prova', `🧑 ${REK} · decide ${OFFICER}`),
  ROW(L('🧵 Thread')),
)));

A('applications-decided-roles-failed', 'Riprova come bottone.', eph(box('warn',
  T(mini('Candidatura #8'), '### ⚠️ Accettata, ruoli non aggiornati', `Non sono riuscito a cambiare i ruoli di ${REK}.`, '-# Sposta il ruolo del bot sopra quei ruoli, poi riprova.'),
  ROW(b('🔁 Riprova', 'p'), L('Esito')),
)));

A('applications-status-open', 'Annuncio con bottone verso il pannello.', pub(box('ok',
  T(head('Reclutamento'), '@everyone', '## 🟢 Candidature aperte', 'Cerchiamo nuovi giocatori.'),
  ROW(L('📝 Candidati')),
)));

A('applications-status-closed-role', 'Stessa forma, grigio.', pub(box('off',
  T(head('Reclutamento'), '<@&600000000000000001>', '## 🔴 Candidature chiuse', 'Lo annunceremo quando riaprono.'),
)));

A('applications-ticket-welcome', 'Ticket nello stesso stile.', pub(box('brand',
  T(head('Ticket', '#3'), '<@&600000000000000001>', `## 🎫 Ticket di ${REK}`, 'Scrivi qui cosa ti serve: lo staff risponde in questo thread.'),
  ROW(b('✖ Chiudi ticket', 'no')),
)));

A('applications-ticket-archive', 'Riga d\'archivio.', pub(box('off',
  T(head('Ticket', '#3'), '### 🗂️ Ticket chiuso', `🧑 ${REK} · chiuso da ${OFFICER} · ⏱️ 26 h`),
  ROW(L('🧵 Thread')),
)));

// ─── Warn ────────────────────────────────────────────────────────────────────────────────
C.warn = {
  oggi: ['/warn issue', '/warn list', '/warn revoke', '/warn ack', 'Apps › Warn'],
  dopo: ['/warn [utente]', 'Apps › Warn'],
  note: 'Con utente: i suoi warn con **Nuovo warn** e la revoca in select. Senza: chi ha raggiunto la soglia, con Prendi in carico. Revoca e presa in carico solo da bottoni.',
};

A('warn-member', 'Revoca in select, Nuovo warn in testa.', eph(box('brand',
  T(head('Moderazione'), `## ⚠️ Warn di ${REK}`, '### 1 attivo su 3'),
  SEP,
  T(`\`#57\` 🟡 avvertimento · <t:1796157000:d> · «absent at the ZvZ»`, '~~`#41` ⚪ nota · <t:1796157000:d>~~ · revocato'),
  SEL('↩ Revoca un warn…', ['#57 · avvertimento']),
  ROW(b('⚠️ Nuovo warn', 'p'), off(b('◀')), off(b('1 / 2')), b('▶')),
)));

A('warn-member-clean', 'Nuovo warn come bottone.', eph(box('info',
  T(mini('Moderazione'), `### ✨ ${REK} ha la fedina pulita`, 'Nessun warn registrato.'),
  ROW(b('⚠️ Nuovo warn', 'p')),
)));

A('warn-form', 'Invariato.', MODAL('⚠️ Warn a Rek',
  F('Motivo', 'Cos\'è successo, in una o due frasi', { para: true }),
  FS('Gravità', ['⚪ Nota', on('🟡 Avvertimento'), '🔴 Grave']),
));

A('warn-issued', 'Revoca come bottone invece di «/warn revoke id:57».', eph(box('ok',
  T(mini('Moderazione'), '### ✅ Warn #57 registrato', `${REK} · 🟡 avvertimento · **2/3** attivi`, '📉 XP ×0,5 fino a <t:1798675200:R> · ✉️ avvisato in privato'),
  ROW(b('↩ Revoca', 'no'), b('🧑 Scheda membro')),
)));

A('warn-revoked', 'Conferma.', eph(box('ok',
  T(mini('Moderazione'), '### ↩ Warn #57 revocato', 'Resta nello storico come revocato.'),
  ROW(b('🧑 Scheda membro')),
)));

A('warn-escalations', 'Una riga per membro con Prendi in carico; revoca in select.', eph(box('warn',
  T(head('Moderazione'), '## ⚠️ Soglia raggiunta · 1', '-# 3 warn attivi su 3'),
  SEP,
  SEC('**rek** · 🔴 3/3 · ultimo <t:1796157000:R>', b('Prendi in carico', 'p')),
  SEP,
  T('**Ultimi warn**', '`#57` rek · 🟡 avvertimento · <t:1796157000:d> · «absent at the ZvZ»'),
  SEL('↩ Revoca un warn…', ['#57 · rek · avvertimento']),
)));

A('warn-escalations-none', 'Nessuna soglia.', eph(box('info',
  T(mini('Moderazione'), '### ✅ Nessuna soglia raggiunta', 'Nessun membro ha raggiunto 3 warn attivi.'),
  ROW(L('Sito')),
)));

A('warn-acked', 'Conferma.', eph(box('ok',
  T(mini('Moderazione'), '### ✅ Presa in carico', '**rek** ora risulta gestito da te.'),
  ROW(b('🧑 Scheda membro')),
)));

A('warn-dm', 'DM: gravità e contatore in evidenza, bottone ticket.', pub(box('warn',
  T(head('Moderazione'), '## ⚠️ Hai ricevuto un warn', '### 🟡 Avvertimento · 2 su 3', '📝 «absent at the \\*\\*ZvZ\\*\\*»', '-# A 3 warn attivi gli officer valutano il tuo caso.'),
  ROW(b('🎫 Pensi sia un errore? Apri un ticket')),
)));

A('warn-dm-reached', 'Soglia raggiunta.', pub(box('err',
  T(head('Moderazione'), '## ⚠️ Hai ricevuto un warn', '### 🔴 Grave · 3 su 3', '📝 «spam»', 'Hai raggiunto la soglia: gli officer valuteranno il tuo caso.'),
  ROW(b('🎫 Apri un ticket')),
)));

// ─── Registro ────────────────────────────────────────────────────────────────────────────
C.audit = { oggi: ['/audit recent'], dopo: ['/audit'], note: 'Il filtro è una select per area invece di testo libero; resta la ricerca testuale come opzione.' };

A('audit-recent', 'Filtro per area in select, paginato.', eph(box('brand',
  T(head('Registro'), '## 📜 Ultime azioni'),
  SEP,
  T('`bank.withdraw.accept` · prelievo #482 · utente #12 · <t:1796237520:R>', '`settings.update` · impostazioni · <t:1796236800:R>', '`bot\'sync\'` · <t:1796236200:R>'),
  SEP,
  SEL('Area…', [on('Tutte'), '💰 Banca', '🗓️ Eventi', '⚙️ Impostazioni', '🤖 Bot']),
  ROW(off(b('◀')), off(b('1 / 4')), b('▶'), L('Registro')),
)));

A.merge('audit-filtered', 'audit-recent', 'È la stessa lista con l\'area scelta nella select (o la ricerca testuale).');

A('audit-empty', 'Filtro ancora a portata.', eph(box('info',
  T(mini('Registro'), '### 🔎 Nessuna azione con «nothing»'),
  SEL('Area…', [on('Tutte'), '💰 Banca', '🗓️ Eventi', '⚙️ Impostazioni', '🤖 Bot']),
)));

// ─── Notifiche ───────────────────────────────────────────────────────────────────────────
C.notifications = { oggi: ['/notify broadcast'], dopo: ['/notify'], note: 'Stesso modulo, senza sottocomando.' };

A('notify-form', 'Invariato.', MODAL('📢 Notifica a tutti i membri',
  F('Titolo', 'Manutenzione del sito sabato alle 10:00'),
  F('Messaggio', 'Quello che i membri leggono quando aprono la notifica.', { para: true }),
));

A('notify-sent', 'Conferma.', eph(box('ok', T(mini('Notifiche'), '### ✅ Notifica inviata', '📢 «Website maintenance on \\*Saturday\\*» · 👥 84 membri'))));
A.merge('notify-sent-one', 'notify-sent', 'Stessa riga con «1 membro».');

A('notify-empty', 'Riscrivi riapre il modulo.', eph(box('warn',
  T(mini('Notifiche'), '### ⚠️ La notifica è vuota', 'Servono un titolo e un messaggio.'),
  ROW(b('✏️ Riscrivi', 'p')),
)));

// ─── Help ────────────────────────────────────────────────────────────────────────────────
C.help = { oggi: ['/help'], dopo: ['/help'], note: 'Con meno comandi l\'help diventa una pagina sola: una riga per pannello.' };

A('help-member', 'Una riga per pannello, con quello che si fa da lì.', eph(box('brand',
  T(head('Comandi'), '## 📖 Cosa puoi fare qui', '-# Solo i comandi che puoi usare'),
  SEP,
  T('🧑 `/me` · profilo, banca, XP, eventi, VOD', '🗓️ `/event` · eventi e iscrizioni', '🛡️ `/regear` · rimborsi', '💰 `/bank` · saldo e prelievi', '🏆 `/leaderboard` · classifica'),
  SEP,
  SEL('Dettagli di un comando…', ['/me', '/event', '/regear', '/bank', '/leaderboard']),
  T('-# 5 comandi nascosti perché richiedono permessi che non hai.'),
)));

A('help-officer', 'Sezione Officer sotto.', eph(box('brand',
  T(head('Comandi'), '## 📖 Cosa puoi fare qui', '-# Comandi consentiti al ruolo **Officer**'),
  SEP,
  T('**Membri**', '🧑 `/me` · 🗓️ `/event` · 🛡️ `/regear` · 💰 `/bank`'),
  T('**Officer**', '🧑 `/member` · ⚠️ `/warn` · 🧾 `/split` · 🎁 `/giveaway` · 📊 `/intel`'),
  SEP,
  SEL('Dettagli di un comando…', ['/member', '/warn', '/split', '/giveaway', '/intel']),
)));

A('help-detail', 'Cosa si fa dal pannello, non più l\'elenco dei sottocomandi.', eph(box('brand',
  T(head('Comandi'), '## ⚠️ /warn', '### `/warn utente:` · `/warn`'),
  SEP,
  T('👤 **Con un utente**: i suoi warn, Nuovo warn, revoca dalla select', '📋 **Senza**: chi ha raggiunto la soglia, Prendi in carico', '🖱️ **Apps › Warn** sul profilo: nuovo warn al volo'),
  T('-# Vedi solo le parti che puoi usare.'),
)));
