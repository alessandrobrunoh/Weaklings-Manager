# Discord bot: rifacimento di comandi, interazioni e messaggi

> Stato: **implementato** (slice 0–7) sul branch `feat/discord-bot-overhaul`, unito in `main` in locale; verifica manuale su un server Discord di test ancora da fare. Le deviazioni dal catalogo sono in §9.
>
> Stato originale: **proposta**, nessuna implementazione. Modalità: Full (cross-component, sicurezza, molti messaggi persistenti).
> Fonti: ispezione di `apps/discord-bot`, `apps/backend`, `apps/frontend` (30-11-2026). I percorsi sono relativi a `apps/`.

## 1. Obiettivo

Un membro può fare dal bot tutto ciò che può fare dal sito **con gli stessi permessi**, e ogni messaggio del bot segue un unico sistema visivo, localizzato e brandizzato per tenant.

### Criteri di accettazione (osservabili)

1. Ogni comando, sottocomando, bottone, select e modal dichiara la propria regola di accesso (permesso, "autore o `*.manage`", pubblico). Senza permesso: risposta effimera localizzata **prima** di qualsiasi effetto collaterale, nessuna chiamata di scrittura al backend.
2. Le decisioni di permesso arrivano dal backend (`GET /api/me/capabilities`), non da liste nel bot. Il bot non chiama mai un endpoint utente senza `X-Discord-Id` (niente contesto superadmin `bot_system` per azioni avviate da un membro).
3. `/help` mostra solo i comandi che l'utente può usare in quel server.
4. Ogni azione che esiste sul sito ha un equivalente Discord **oppure** un bottone "Apri sul sito" con deep link (vedi §5, confine di scope).
5. Tutti i messaggi usano un solo kit (`ui/`): stessi colori, intestazioni, stile errori, timestamp, numeri; nessun "Weaklings"/"[REDACTED]" hard-coded; nessun `err.message` grezzo mostrato.
6. Copia in IT + EN: risposte effimere nella lingua dell'utente, messaggi pubblici nella lingua del server.
7. I messaggi già pubblicati (card evento, calendario, pannello application, giveaway, forum split) vengono aggiornati in loco al nuovo formato senza duplicati.

### Non-obiettivi

- Amministrazione di piattaforma (`/platform/*`): resta solo web.
- Editor complessi non adatti a Discord: costruttore comp/party structure drag-and-drop, OCR split, import bank-log, test di combattimento, matrice permessi, branding. Dal bot: vista + deep link.
- Configurare i canali/ruoli del bot da Discord (resta in Admin → Discord integration).
- Condividere fisicamente i dizionari i18n col frontend (non c'è workspace npm comune; si valuta dopo).

## 2. Stato attuale (verificato)

### Autorizzazione

| Fatto | Evidenza |
|---|---|
| Unico gate Discord: `setDefaultMemberPermissions(ManageGuild)` su `/applications-panel`; il resto ha solo "(Officer+)" nella descrizione | `discord-bot/src/commands/applications-panel.ts:15`, `event-create.ts:9`, `warn.ts:9`, `xp.ts:9` |
| I comandi slash passano tenant gate + allowlist alleanza hard-coded + header attore | `services/command-gate.ts:19-77`, `services/actor.ts:12-28` |
| Bottoni/select/modal **non** passano tenant gate né allowlist | `src/index.ts:142-178` |
| Tre modelli di autorizzazione diversi: ruolo Discord/ManageGuild (application), endpoint `management-authority` (solo Ping), solo backend (tutto il resto) | `handlers/button.ts:258-264`, `services/event-authority.ts:20-67` |
| Bang command: ogni comando come `!nome`, ignora i default permission Discord, **rimuove `Ephemeral`** (dati privati in canale), il modal parcheggiato va a chi clicca per primo | `services/bang-command.ts:235-241,371-390`, `src/index.ts:147-161` |
| `/applications-panel` pubblica il pannello **prima** che il backend verifichi `admin.settings.manage` sul `PUT` | `applications-panel.ts:33-34` |
| Probabile bug: `interaction.message.edit` su messaggi effimeri (Leave/Join da `/event-join`, `bank:request_all`) fallisce dopo una scrittura riuscita | `handlers/button.ts:609,730,949-953`, `commands/event-join.ts:119-131` |

### Backend

- Permessi: enum `Permission` in `backend/crates/identity/src/auth/permissions.rs:39-317`; implicazioni legacy in `permission_cache.rs:27-65`; regola eventi "creatore o `events.manage`" in `events/src/events/router.rs:2309-2328`.
- Il bot è autenticato da `X-Bot-Secret` + `X-Guild-Id` + `X-Discord-Id` + `X-Discord-Role-Ids` (`identity/src/auth/rbac.rs:279-454`). **Senza `X-Discord-Id` la richiesta è superadmin** (`rbac.rs:323-338`).
- `GET /api/me/capabilities` funziona già con gli header del bot e restituisce permessi, moduli, comandi (`identity/src/capabilities/router.rs:27-89`, `model.rs:80-131`). Il bot non lo usa. `CommandEntry.required_permission` è però solo il permesso *view* del modulo: insufficiente per gating per azione.
- Il catalogo elenca `event-start`/`event-stop` che il bot non registra (`capabilities/catalogue.rs:203-215`).
- 403 da permesso mancante: `AppError::Forbidden(String)` senza `code` stabile (`core/src/errors.rs`, `permission_cache.rs:214-218`) → il bot non può tradurlo.
- Il backend posta embed propri con header "WEAKLINGS" fisso (`identity/src/audit/service.rs:340-413`, `albion/notify.rs`, `bank_log/reminder.rs:54-62`).

### Messaggi

- Quasi tutto embed classici; Components V2 solo in calendario eventi e pannello application (`embeds/event.embed.ts:490-592`, `embeds/application.embed.ts:281-318`). discord.js **14.27.0**.
- Lingue miste: application/ticket/build/panel in italiano o misto, il resto inglese; solo flash/join/thread hanno IT/EN, con resolver copiato tre volte (`flash-copy.ts`, `event-join-copy.ts`, `event-thread-copy.ts`). Locale preso a volte da utente, a volte da guild, a volte assente.
- Brand fisso in ~12 punti (`roster.ts:49`, `users.ts:45`, `battle.embed.ts:81,151`, `event.embed.ts:243,392`, `split-summary.ts:159`, `warn.ts:87-116`, …).
- Duplicazioni: select ruolo ×3, riga Prev/Next ×4, barre ASCII ×2. Codice morto: `buildEventCalendarEmbed`, `buildEventCalendarActionRows`, `buildApplicationPanelEmbed`, `buildApplicationPanelComponents`.
- Nessun test su `commands/*` e `handlers/*`; test embed strutturali; contract test API (`api/api-contract.test.ts`).

### Copertura funzionale del bot rispetto al sito

| Modulo | Bot oggi | Mancante |
|---|---|---|
| Eventi/flash | lista, crea, join/leave, roster, ping, undo flash, calendario | edit, cancel/uncancel, start/stop manuale, archive, partecipanti, link battaglie |
| Banca | saldo, prelievo totale, accept/reject (bottoni dal backend) | prelievo parziale, storico, transazioni, pending list |
| Split | solo mirror forum | lista, dettaglio, stato (complete/lost), partecipanti |
| Regear | — | richiesta, lista, accetta/rifiuta |
| Warn/XP | warn, warns, unwarn, xp, rank, leaderboard | ack escalation, ledger |
| Membri/Albion | users, link, register, player, roster | ruoli, block/unblock, unlink, certificazioni armi |
| Giveaway | join/leave | crea, estrai, annulla |
| Comps/build | vista build | vista comp (CRUD → sito) |
| Battaglie/intel | lista battaglie | dettaglio, scout da battaglia, report |
| Notifiche/audit | — | broadcast, audit recente |
| Application/ticket | completo | permesso unificato su `applications.manage` |

## 3. Alternative e decisione

| Opzione | Pro | Contro |
|---|---|---|
| A. Ritocchi incrementali sul codice esistente | basso rischio immediato | non risolve i tre modelli di permesso né la duplicazione; ogni nuovo comando riproduce i problemi |
| **B. Nuovo framework di interazione + kit messaggi, migrazione modulo per modulo** (raccomandata) | permessi dichiarativi e testabili in un punto; ogni slice è atterrabile; i vecchi comandi convivono finché non migrati | richiede uno slice di fondazione prima del valore visibile |
| C. Riscrittura completa in un colpo | design pulito | PR enorme, poller (2.7k righe) e messaggi persistenti a rischio, impossibile da rivedere |

**Decisione proposta: B.** Il backend resta l'unica autorità; il bot fa un pre-check con le capabilities solo per UX e per evitare effetti collaterali Discord prima del rifiuto.

## 4. Design proposto

### 4.1 Flusso di autorizzazione

```mermaid
sequenceDiagram
  participant U as Membro
  participant D as Discord
  participant R as Router bot
  participant C as CapabilityCache
  participant B as Backend
  U->>D: /event cancel id:42
  D->>R: interaction
  R->>R: tenant gate + modulo abilitato
  R->>C: capabilities(guild, user, roleIds)
  C-->>B: GET /api/me/capabilities (If-None-Match)
  B-->>C: 200 / 304
  alt regola "permesso" non soddisfatta
    R-->>D: effimero "Ti serve events.manage" (localizzato)
  else regola "autore o manage"
    R->>B: GET /api/events/42/management-authority
    B-->>R: can_manage
  end
  R->>R: conferma (azione distruttiva)
  R->>B: POST /api/events/42/cancel (attore)
  B-->>R: 200 oppure 403 code=permission_denied
  R-->>D: risultato con kit ui/
```

Proposto. La cache è per `(guild, user, hash(roleIds))`, TTL 60 s, usa l'ETag già supportato dall'endpoint; invalidata dall'evento `guildMemberUpdate` quando cambiano i ruoli.

### 4.2 Definizione dichiarativa dei comandi (pseudocodice, non verificato)

`discord-bot/src/framework/command.ts`, nuovo:

```ts
export const eventCommand = defineCommand({
  name: 'event',
  module: 'events',                      // deve coincidere con catalogue.rs
  subcommands: {
    list:   { access: member(),                         run: listEvents },
    create: { access: perm('events.create'),            run: openCreateModal },
    cancel: { access: ownerOr('events.manage', eventOwner), confirm: 'destructive', run: cancelEvent },
    start:  { access: ownerOr('events.manage', eventOwner), run: startEvent },
  },
  options: { /* builder discord.js + localizzazioni da copy/ */ },
});
```

- `access` è l'unica fonte per gating, `/help`, filtro dell'autocomplete e test di matrice.
- `ownerOr` interroga `management-authority` (eventi) o confronta `created_by` (comp, build, split) come fa il sito (`frontend/src/app/features/comps/comp-access.ts`, `features/splits/split-access.ts`).
- `run` riceve un `ctx` con `ctx.api` **sempre attore** (`ActorApi`), `ctx.t` (copia nella lingua giusta), `ctx.ui` (kit).

### 4.3 Router dei componenti con ID tipizzati

`discord-bot/src/framework/components.ts`, nuovo:

```ts
export const eventLeave = defineComponent({
  id: 'ev:leave',                         // codec: ev:leave:{eventId}
  params: { eventId: int() },
  access: member(),
  ackMode: 'update',                      // update() del messaggio sorgente: funziona anche su effimeri
  run: async (ctx, { eventId }) => { /* ... */ },
});
```

- Lo stesso gate di tenant, modulo e permessi dei comandi (chiude il buco di `src/index.ts:142-178`).
- `ackMode: 'update'` sostituisce `interaction.message.edit` (bug degli effimeri).
- Gli ID restano entro i 100 caratteri e hanno un prefisso di versione. I vecchi ID (`event:join:…` ecc.) restano mappati da un adapter finché i messaggi persistenti non sono migrati.

### 4.4 Separazione dei client API (modifica dei tipi)

```diff
- export class ApiClient { get(url, discordId?) ... }
+ export class SystemApi { /* poller, settings, vod-forum: nessun attore */ }
+ export class ActorApi  { /* sempre con X-Discord-Id + ruoli; unico tipo esposto a ctx */ }
```

Il compilatore impedisce che un handler avviato da un membro usi il contesto superadmin. Cosa cambia:

- il parametro opzionale `discordId?` sparisce dalle chiamate utente;
- `applications-panel` controlla il permesso prima di `channel.send`.

### 4.5 Backend (piccolo, additivo)

1. **Permessi per comando nel catalogo.** `catalogue.rs` passa da una lista di nomi a una lista di voci `{ name, subcommand?, permission: AnyOf([...]) | OwnerOr(..) | Member }`. `CommandEntry` guadagna `required_permissions: Vec<String>` e `rule`. Il bot verifica che il catalogo e i suoi `defineCommand` coincidano, con un test sullo snapshot OpenAPI.
2. **403 tipizzato.** `Permissions::require` restituisce `code: "permission_denied"` con `details.permission`, per tradurre l'errore e mostrare il permesso mancante.
3. **OpenAPI.** Documentare `bot_secret` su `/api/me/capabilities`, insieme agli endpoint oggi mancanti dallo spec (`/applications/*`, `/tickets/*`, `/events/{id}/roster*`), così il contract test li copre.
4. **Impostazione `discord_locale`** (`it` | `en` | `auto`) in `guild_settings` per la lingua dei messaggi pubblici, con un campo in Admin → Discord integration.
5. **Brand dei messaggi postati dal backend.** `audit/service.rs`, `albion/notify.rs` e `bank_log/reminder.rs` usano il nome e il colore del tenant. In alternativa delegano il rendering al bot, che è preferibile a lungo termine ma fuori da questo piano.

### 4.6 Sistema dei messaggi

**Formato:** Components V2 per tutte le card nuove e per quelle persistenti (evento, calendario, pannelli, giveaway, split, report battaglia). Le notifiche brevi restano V2 con un solo `TextDisplay`. Vincoli:

- massimo 40 componenti per messaggio;
- massimo 4000 caratteri di testo;
- niente `content` né `embeds` con il flag attivo.

Il poller migra già messaggi legacy aggiungendo il flag con `embeds: []` (`poller.ts:983-986,1580`), quindi la migrazione in loco è provata.

**Kit `ui/`:**
- `card({ tone, title, body, sections, actions })`
- `notice(kind)` con i toni `success`, `info`, `warning`, `denied`, `error`
- `confirm(action)`
- `paginator(kind, page)`
- `ts(date, style)`
- `silver(n)`
- `bar(value, max)`
- `deepLink(path)`

**Toni:** un colore e un'icona per ciascuno. `denied` è diverso da `error`: permesso mancante e guasto non si confondono. Un rifiuto riuscito, come il rifiuto di un prelievo, è `success`, non rosso.

**Errori:** `ApiError` viene tradotto con `code` e status in una chiave di copia. Il dettaglio tecnico va solo nei log, insieme a un ID di correlazione mostrato all'utente.

**i18n:**
- `copy/en.ts` è la fonte, dichiarata `as const`;
- `copy/it.ts` è tipizzato sulla fonte, con lo stesso schema di `frontend/src/app/i18n/en.ts`;
- un unico resolver sostituisce le tre copie esistenti;
- le descrizioni dei comandi hanno `setNameLocalizations` e `setDescriptionLocalizations`.

Regola della lingua:
- effimero → `interaction.locale`;
- pubblico → `discord_locale`, poi `guild.preferredLocale`, poi `en`.

**Template application:** restano modificabili dall'admin. I default vengono riscritti in IT e EN corretti, e il typo "applicatione" sparisce.

Card evento proposta (Components V2, ~desktop):

```
┌ ▌ ⚔ ZvZ Mercoledì · ORGANIZZATO ───────────────────────────┐
│ Mass  <t:…:t> (tra 2 ore)   Start <t:…:t>   Comp: Brawl 20  │
│ Organizzatore @Mario · Voce: #mass-zvz                       │
│ ─────────────────────────────────────────────────────────── │
│ Tank 3/4   Healer 4/4   DPS 9/12   Support 2/2   Bench 3     │
│ ─────────────────────────────────────────────────────────── │
│ [Partecipa ▾]  [Esci]  [Roster]  [⋯ Gestisci]  [Apri sito ↗] │
└──────────────────────────────────────────────────────────────┘
```

Il bottone "Gestisci" apre un menu effimero che mostra solo le azioni consentite all'utente: modifica, ping, start/stop, annulla, archivia, partecipanti.

### 4.7 Mappa dei comandi proposta

I comandi sono raggruppati per modulo del catalogo. Tutti i comandi di primo livello sono circa 20, sotto il limite Discord di 100 per server e 25 sottocomandi per gruppo.

| Comando | Sottocomandi | Regola |
|---|---|---|
| `/help` | — | membro; elenca solo ciò che è accessibile |
| `/me` | profilo, saldo, rank, eventi, vod | membro, dati propri |
| `/event` | `list` `view` `roster` `join` `leave` | membro |
| `/event` | `vod` (link video, nel thread dell'evento) | `vod.submit` |
| `/event` | `create` | `events.create` |
| `/event` | `edit` `cancel` `uncancel` `start` `stop` `archive` `remind` `participant add/remove` `battles link` | autore o `events.manage` |
| `/event` | `calendar-refresh` | `events.edit` |
| `/flash` (+ context menu) | — | `events.create` |
| `/join`, `/leave` | nel thread evento | membro |
| `/bank` | `balance` `withdraw [importo]` `history` | membro |
| `/bank` | `pending` `approve` `reject` | `bank.withdraw.accept` |
| `/bank` | `tx add/edit/delete` | `bank.transactions.*` |
| `/split` | `list` `view` | `splits.view` |
| `/split` | `status` `participant` | autore o `splits.edit` |
| `/split` | `create` (modal minimale) | `splits.create` |
| `/regear` | `request` | `regear.request` |
| `/regear` | `list` `approve` `reject` | `regear.adjudicate` |
| `/warn` | `issue` `revoke` | `warns.issue` |
| `/warn` | `list` | `warns.view` |
| `/warn` | `ack` | `warns.issue` + `progression.settings.manage` |
| `/xp` | `adjust …` | `progression.adjust` |
| `/rank`, `/leaderboard` | — | `progression.view` |
| `/member` | `view` | `roles.manage` (come `GET /users/{id}`) |
| `/member` | `roles add/remove` `block` `unblock` | `roles.manage` |
| `/member` | `weapons certify` | `users.weapons.certify` |
| `/albion` | `register` `link` `unlink` `player` `roster` | membro (admin link: `roles.manage`) |
| `/giveaway` | `create` | `giveaways.create` |
| `/giveaway` | `draw` `cancel` | `giveaways.manage` |
| `/giveaway` | `list` | `giveaways.view` |
| `/build`, `/comp` | `view` | `comps.*.view`; modifica → deep link |
| `/battle` | `list` `view` | `fights.view` |
| `/battle` | `scout` | `intel.create` |
| `/intel` | `report` `player` | `intel.report.view` |
| `/notify` | `broadcast` | `notifications.broadcast` |
| `/audit` | `recent` | `audit.view` |
| `/admin` | `applications panel` `applications open/close` | `admin.settings.manage` / `applications.manage` |
| User context menu | "Profilo", "Warn" | come `/member view`, `/warn issue` |

- **Registrazione per server.** Si registrano solo i moduli abilitati per quel tenant, usando `GET /api/tenants/{id}/capabilities` (`router.rs:106-126`). Questo sostituisce `ALLIANCE_ALLOWED_COMMANDS`.
- **Nessun `default_member_permissions`.** Non c'è una corrispondenza affidabile fra i permessi Discord e i permessi dell'app. I comandi sono visibili a tutti e bloccati a runtime, e `/help` mostra a ciascuno solo i suoi.
- **Bang command: rimossi** (decisione del 30-11-2026). Si usano solo slash command e context menu. `services/bang-command.ts`, il bottone `bang:open-modal` e il loro listener vengono eliminati nello slice 0. Il guadagno XP sui messaggi (`message-xp-gate.ts`) è un'altra cosa e resta.

## 5. Slice rivedibili

Ogni slice termina con un `Ready for review` e uno **stop**. Si lavora su un unico branch `feat/discord-bot-overhaul` (oppure un branch per slice, se preferisci PR separate), con commit coerenti.

| # | Esito | Scope | Verifica | Rischi / dipendenze |
|---|---|---|---|---|
| **0** | **Fix di sicurezza immediati**, indipendenti dal resto | Rimuovere i bang command: `bang-command.ts`, `bang:open-modal`, il listener e i loro test. `applications-panel.ts`: pre-check del permesso prima di `send`. Ack `update()` al posto di `message.edit` su effimeri. Tenant gate sui componenti. README aggiornati. | Test di regressione RED→GREEN per i fix; `npm test --prefix discord-bot` | Atterrabile da solo; nessuna dipendenza. Chi usa `!` perde il comando: va annunciato nel server |
| **1** | **Fondazione + walking skeleton**: `/help` e `/warn` (issue/list/revoke) end-to-end sul nuovo framework | `framework/` (command, component, access, ctx); `ActorApi`/`SystemApi`; `CapabilityCache`; `ui/` kit; `copy/` IT/EN; mappatura errori. Backend: regole per comando nel catalogo, `permission_denied`, OpenAPI. I vecchi `/warn` `/warns` `/unwarn` vengono rimossi. | Harness con interazione fittizia (nuovo) per comandi e componenti. **Test di matrice dei permessi**: per ogni `access`, un utente senza permesso → `denied` e zero chiamate di scrittura. Test Rust del catalogo. Contract test. | Il catalogo condiviso deve restare allineato: un test confronta i nomi del bot con lo snapshot OpenAPI |
| **2** | **Eventi e flash** sul nuovo sistema | `/event *`, `/flash`, `/join`/`/leave`, menu Gestisci; card evento, calendario, mass/start/reminder in V2; migrazione in loco dei messaggi del poller; adapter per i vecchi custom ID | Snapshot JSON dei payload (golden file, utili anche alla tua revisione visiva). `poller.test.ts` aggiornato. Checklist manuale su un server di test: message, calendar, forum, flash, link di alleanza. | Il più rischioso: messaggi persistenti e checkpoint. Prima il rendering, poi le azioni. Rollback: flag per formato legacy per tenant |
| **3** | **Economia**: `/bank`, `/split`, `/regear` | Comandi, bottoni accept/reject resi dal bot (il backend chiede, il bot rende), forum split in V2 | Matrice permessi; test "autore o edit" sugli split; snapshot | Dipende da 1 |
| **4** | **Persone e progressione**: `/member`, `/albion`, `/xp`, `/rank`, `/leaderboard`, `/me`, context menu utente | Comandi e card | Matrice; test su dati privati (`/me` sempre effimero) | Dipende da 1 |
| **5** | **Community**: application/ticket con regola unica `applications.manage`, giveaway create/draw/cancel, `/admin applications` | Pannello e template IT/EN; giveaway card | Test del flusso application completo con harness; snapshot | Allineare il ruolo manager Discord a `applications.manage`: decisione da migrare (vedi domanda 4) |
| **6** | **Lettura e operazioni**: `/battle`, `/intel`, `/build`, `/comp`, `/notify`, `/audit`, deep link | Comandi e card | Matrice; snapshot | Dipende da 1 |
| **7** | **Messaggi del backend + pulizia** | Brand per tenant e copia in `audit/service.rs`, `albion/notify.rs`, `bank_log/reminder.rs`; `discord_locale` in admin; rimozione di codice morto, vecchi comandi e allowlist; README aggiornati | `cargo test` dei crate toccati; frontend build per il campo admin; test bot | Ultimo, così i vecchi messaggi restano coerenti fino alla fine |

Gli slice 3–6 sono indipendenti fra loro dopo l'1 e possono andare in parallelo su worktree separati.

## 6. Verifica (oltre agli slice)

- **Matrice dei permessi generata** da `access` di comandi e componenti, eseguita in CI: è la prova principale del requisito "seguendo i permessi".
- **Golden payload** per ogni builder (`*.payload.json`), con diff in review. Nessun pixel test.
- **Contract test** esistente esteso alle nuove rotte.
- **Test manuale** su un server Discord di test, con tre account: membro, officer, admin. Una checklist per slice è nel PR.
- Mutation testing solo su `framework/access.ts` e sul codec degli ID, se il costo è accettabile.

## 7. Rilascio e rollback

- Ogni slice è atterrabile. I vecchi comandi vengono rimossi nello stesso slice che introduce il sostituto, così non ci sono due versioni visibili.
- La registrazione dei comandi è per server, quindi un deploy aggiorna i comandi in pochi secondi. Rollback = deploy precedente.
- Messaggi persistenti: il poller ri-renderizza al prossimo tick. Il checkpoint non cambia schema, si aggiungono solo campi.
- Il deploy del backend precede quello del bot negli slice che toccano entrambi. Le modifiche backend sono additive, quindi il vecchio bot continua a funzionare.

## 8. Decisioni, rischi e domande aperte

### Decise (30-11-2026)

- **Scope:** azioni operative su Discord; editor complessi solo sul sito, con deep link (§1 non-obiettivi).
- **Bang command:** rimossi, nello slice 0.
- **Lingua:** IT + EN automatico. Gli effimeri usano la lingua dell'utente, i pubblici l'impostazione `discord_locale` del server.
- **Nomi:** comandi raggruppati per modulo. I vecchi nomi spariscono nello slice che introduce i nuovi.
- **Application:** l'unico permesso è `applications.manage`. Il ruolo manager Discord (`discord_applications_manage_role_id`) non dà più accesso da solo: va mappato a un ruolo del sito. Nello slice 5 un avviso in Admin → Candidature segnala i server in cui quel ruolo non è collegato a nessun ruolo con `applications.manage`.
- **Catalogo dei messaggi:** la pagina di revisione con l'anteprima di ogni formato fa da riferimento visivo per gli slice 2–7.

### Aperte e rischi

5. **Rischio:** chi conosce i vecchi nomi (`/event-create`, `/warns`) non li trova più. `/help` e un annuncio nel server per ogni slice compensano.
6. **Rischio:** `X-Discord-Role-Ids` è fidato senza ri-verifica (`rbac.rs:406`). È accettabile perché protetto dal secret, ma va documentato.
7. **Rischio:** il poller (`services/poller.ts`, ~2.7k righe) mescola rendering e logica. Lo slice 2 estrae solo i builder, senza ristrutturare il ciclo.

## 9. Esito dell'implementazione (30-11-2026)

Tutti i comandi, bottoni, menu e form sono sul framework. `src/commands/`, `src/handlers/`, l'allowlist d'alleanza e `LEGACY_COMMANDS_REMAIN` sono stati rimossi: i server d'alleanza restano limitati dai moduli che il backend offre loro. I vecchi custom ID sui messaggi già pubblicati sono instradati dai parser `legacy` dei componenti.

### Deviazioni dal catalogo e dal piano

- **Permessi allineati alle rotte:** `/battle scout` richiede `intel.create`, perché la rotta di scout controlla quello; `/admin applications open|close` richiedono `admin.settings.manage`, perché scrivono le impostazioni.
- **Eventi:** card e roster raggruppano per build, perché l'API non dà ruoli né party; lista e calendario non mostrano il numero di iscritti; un solo link al sito (`/events/{id}`); il richiamo della mass menziona ruoli e partecipanti, l'avviso di start nessuno; il promemoria conta i minuti fino alla mass; ci si può iscrivere anche a evento live.
- **Banca:** il prelievo parziale chiede i crediti interi più vecchi che ci stanno, e la risposta dice il totale reale. Se il credito è su più gilde d'alleanza, il bot rimanda al sito.
- **Split:** `/split participant` è un solo sottocomando con scelta add/remove, come nel catalogo backend.
- **Regear:** solo morti degli ultimi 7 giorni; Approva paga la stima (un altro importo si imposta sul sito); la coda mostra 5 richieste, per restare sotto il limite di 40 componenti di Discord; le morti non richiedibili sono righe di testo con il motivo.
- **Persone:** la certificazione arma è sì/no; il livello dichiarato resta del membro. `/xp adjust` è un solo sottocomando con scelta della modalità. `/users` non ha un successore.
- **Candidature:** il menu di decisione mostra "Candidatura #id" e l'orario, non il candidato: manca una rotta GET per ID. I template `no_permission`, `error_message` e `final_title` non sono più usati.
- **Giveaway:** il form non ha premi a oggetti né numero di vincitori (il backend ne ha uno). La card arriva al tick successivo del poller.
- **Lingua:** solo italiano e inglese. Con "Automatico" un server in un'altra lingua riceve l'inglese.

### Da fare

- Verifica manuale su un server Discord di test (message, calendar, forum, flash, link d'alleanza, card persistenti).
- La regola del canale flash è in due posti (`modules/events/runtime.ts` e `SettingsService.eventChannelRoutes`).
- Un membro senza `giveaways.view` che apre "⋯" su un giveaway riceve l'avviso di accesso al modulo invece del 🔒 `giveaways.manage`.
