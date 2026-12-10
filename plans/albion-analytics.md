# Analisi Albion: integrare le statistiche dello showcase nel gestionale

> Stato: **slice 0–8 implementate** sul branch `feat/albion-analytics` (09-12-2026). Modalità: Full (backend + frontend + dati, molte pagine esistenti toccate).
> Fonti: ispezione di `apps/backend`, `apps/frontend`, `docs/mockups/showcase/` (09-12-2026). I percorsi sono relativi a `apps/`.

## 1. Obiettivo

Le statistiche dello showcase (`docs/mockups/showcase/`, 15 pagine, ~330 grafici) diventano parte del gestionale, con **meno pagine, nessun dato ripetuto due volte e ogni grafico legato a una decisione** di un officer o di un membro.

### Criteri di accettazione (osservabili)

1. Un solo posto per ogni domanda: "come va la gilda" (Intel → Panoramica), "com'è andato questo fight" (Fight), "come gioca questo membro" (Membro), "che comp usiamo e contro cosa vinciamo" (Composizioni), "chi ci batte e chi ci uccide" (Avversari), "quanto pesa l'alleanza" (Alleanza).
2. Un solo classificatore arma → ruolo, nel backend, con tabella curata (Rootbound ed Earthrune = tank, Holy Staff = healer, mai "DPS" come ripiego: `sconosciuto` resta sconosciuto). Il frontend non deduce più ruoli da solo.
3. "Chi ha ucciso" = il partecipante con più danni dal lato del killer (stessa alleanza, altrimenti stessa gilda), non l'ultimo colpo. Mai più "moriamo dalle Holy Staff".
4. Ogni pagina usa i componenti condivisi (`app-summary-band`, `app-data-table`, `app-tabs`, `app-chart`, stati vuoto/errore/caricamento) e il tema grafici di `shared/components/chart/chart-theme.ts`; nessun grafico a doppio asse.
5. Tutte le stringhe in i18n nelle 5 lingue; contratto OpenAPI aggiornato; test backend e frontend verdi.
6. Le vecchie URL (`/guild`, `/intel/fights`) reindirizzano alla nuova casa del contenuto.

### Non-obiettivi

- Confronto delle mappe per l'hideout (bonus locali, gathering per zona): analisi una tantum, non una pagina.
- Prezzi di mercato live dall'Albion Data Project nelle pagine (già usati solo per le stime delle perdite).
- Statistiche di altre gilde oltre a quelle viste nelle nostre battaglie.

## 2. Stato attuale (verificato)

### Cosa esiste già

| Area | Dove | Contenuto |
|---|---|---|
| Lista battaglie | `/battles` (`features/battles/battles.ts`) | righe = fight canonici, band KPI, tab gilda/personale |
| Dettaglio battleboard | `/battles/:id` (`battle-detail.ts`, 2.5k righe) | timeline, momentum, comp per lato, giocatori, gilde, kill feed |
| Dettaglio fight | `/fights/:id` (`fight-detail.ts`, 2k righe + `fight-momentum.ts`) | momentum, confronto tattico, gilde, giocatori, roster pianificato, segmenti; **niente kill feed** |
| Trend fight | `/fights/trends` | 30 gg vs 30 gg precedenti; linkato solo dall'header battaglie |
| Intel | `/intel` + tab (overview, players, fights, comps, opponents) | roster con compliance build, dossier nemici, scout, matchup |
| Report gilda | `/guild` (`guild-overview.ts`, 1.1k righe) | 5 tab (overview, roster & ops, economia, meta, classifiche); **nessun link nel menu** |
| Morti | `/regears` | solo morti nei nostri eventi, per il regear |

### Problemi

| Fatto | Evidenza |
|---|---|
| Tre classificatori di ruolo in disaccordo; quello backend manda tutto ciò che non conosce in DPS (Rootbound/Earthrune → DPS) | `backend/crates/battles/src/battles/roles.rs:40-76`, `frontend/.../battle-detail.ts:2378`, `fight-detail.ts:962` (sempre `other`) |
| Le stesse cifre in 3-4 posti: K/D, fame e win rate in `/battles`, `/fights/trends`, `/intel` overview, `/guild` overview | pagine sopra |
| `/intel/fights` duplica `/battles` (stessa lista di fight, filtri diversi) | `intel-fights.ts`, `battles.ts` |
| Partecipanti alle kill (danni/cure) e gear del killer esistono solo dentro `kills_json.raw` | `entities/src/battles.rs`, `battles_evidence.rs` (`battle_kills` senza partecipanti) |
| Nessuna statistica di vita dei membri (PvE, raccolta, crafting) salvata | `identity/src/albion/router.rs` mappa solo kill/death fame |
| Nessuna analisi alleanza, nessuna sessione di mass (gruppo di fight ravvicinati), nessun lato "amici" (terze parti che uccidono i nostri nemici) | `core/src/albion_common.rs:26` `FriendlySide` = solo noi + alleati configurati |

## 3. Architettura delle informazioni (proposta)

Menu → sezione Operazioni: **Battaglie** e **Intel** restano le due voci; `/guild` sparisce come pagina separata.

```
Battaglie                      (lista fight + dettaglio: "cosa è successo")
  /battles                     lista fight, filtri, band KPI del periodo
  /fights/:id                  dettaglio fight: Panoramica · Giocatori · Kill feed · Gilde · Round
  /battles/:id                 resta come vista del singolo round (link dal tab Round)

Intel                          ("cosa significa e cosa fare")
  /intel                       Panoramica: band KPI, trend, quando combattiamo, cosa ci fa vincere
  /intel/players               Membri: tabella unica (combattimento + produzione)
  /intel/players/:id           Membro: armi, ruoli, morti (chi lo uccide), compliance, vita
  /intel/comps                 Composizioni: le nostre per taglia, quelle nemiche, ruoli per arma
  /intel/opponents             Avversari: gilde e giocatori nemici, chi ci uccide, matchup, scout
  /intel/alliance              Alleanza: peso delle gilde dell'alleanza, insieme vs da soli
```

### Dove finisce ogni pagina dello showcase

| Showcase | Destinazione | Note sulla de-duplicazione |
|---|---|---|
| `index`, `guild` | Intel → Panoramica | la band KPI unica sostituisce quelle di `/guild`, `/intel`, `/fights/trends` |
| `battles`, `fights`, `fight` | Battaglie (lista + dettaglio fight) | il fight diventa la vista principale; il battleboard è un "round" |
| `mass` | Intel → Panoramica, sezione "Quando combattiamo" | heatmap giorno × ora e sessioni; niente pagina a parte |
| `roster`, `player` | Intel → Membri / Membro | un'unica tabella; la vista `/users/:id` tab combat rimanda qui |
| `comps`, `roles` | Intel → Composizioni | la tabella "ruoli armi" diventa un pannello di riferimento, non una pagina |
| `rivals`, `killboard` | Intel → Avversari | "chi ci uccide / chi uccidiamo" come tab dentro Avversari |
| `deaths` | Membro (morti del singolo) + Avversari (chi ci uccide) | le morti di gilda come sezione della Panoramica, non pagina |
| `alliance` | Intel → Alleanza | nuova |
| `intrecci` | distribuiti: ogni incrocio va nella pagina dove si prende la decisione | es. "vantaggio numerico → win rate" in Panoramica, "quota healer" in Composizioni |

Regola per ogni sezione: titolo che è una domanda, una frase di risposta con il numero chiave, un solo grafico. Se due grafici rispondono alla stessa domanda, ne resta uno.

## 4. Modello dati e backend

1. **Ruoli**: `roles.rs` passa alla tabella curata (porting di `docs/mockups/showcase/tools/roles.py`, 136 armi, con `kind` e `sure`). Tier 1 (build della gilda) resta prioritario. Nuovo valore `Unknown` per armi non in tabella e famiglia sconosciuta. Re-derivazione con `REPAIR_VERSION` +1.
2. **Partecipanti alle kill**: nuova tabella `battle_kill_participants` (kill, player, guild, alliance, damage, healing, is_killer_side) popolata dall'evidence writer da `raw.Participants`; colonna `top_damage_player_key` su `battle_kills` (regola "chi ha ucciso").
3. **Gear del killer**: `battle_kill_items` aggiunge `side` (victim/killer) così le comp nemiche e "con cosa ci uccidono" non leggono più il JSON.
4. **Lati**: `FriendlySide` resta per noi + alleati configurati; il calcolo per fight aggiunge `friend` (terzi con ≥2 kill sui nostri nemici e nessuna kill su di noi) e `third`. Esposto nei DTO come `side: own|ally|friend|enemy|third`.
5. **Sessioni**: funzione pura che raggruppa i fight con gap ≤ 40 min (nessuna tabella, calcolata nei report).
6. **Statistiche di vita dei membri**: nuova tabella `albion_member_stats` (player_id, pve, gathering per risorsa, crafting, fishing, farming, crystal, fetched_at) aggiornata 1 volta al giorno dal worker di sync da `/guilds/{id}/members`.
7. **Endpoint**: si estendono quelli esistenti invece di crearne di paralleli:
   - `GET /api/fights/{id}`: + kill feed risolto, comp per lato (ruoli), "chi ci uccide".
   - `GET /api/intel/overview`: + heatmap giorno×ora, sessioni, fattori di vittoria (numeri, IP, quota healer/tank). Assorbe `GET /api/intel/report` per la parte overview.
   - `GET /api/intel/roster` / `{user_id}`: + statistiche di vita, morti con killer reale.
   - `GET /api/intel/comps`: + comp per taglia, comp nemiche, tabella ruoli.
   - nuovo `GET /api/intel/killers` (chi ci uccide / chi uccidiamo, per arma e giocatore) dentro Avversari.
   - nuovo `GET /api/intel/alliance`.

## 5. Frontend

- Tema grafici: `chart-theme.ts` è già validato con la stessa palette dello showcase. Si aggiungono le regole di forma dello showcase (barre ≤ 24 px con angolo arrotondato in punta, linee 2 px senza smoothing, griglia appena visibile, ciambelle invece di torte, heatmap a una tinta) in un solo punto (`chart.ts`), così valgono per tutti i grafici esistenti.
- Un solo `inferRole` lato frontend: nessuno. I ruoli arrivano dal backend.
- `battle-detail.ts` e `fight-detail.ts` (4.5k righe) condividono kill feed, tabelle giocatori e comp per lato: estratti in componenti in `features/battles/shared/` prima di aggiungere roba nuova.
- `/guild` → redirect a `/intel`; `/intel/fights` → redirect a `/battles`; `/fights/trends` → sezione della Panoramica.

## 6. Slice

| # | Slice | Contenuto | Verifica |
|---|---|---|---|
| 0 | Fondamenta | classificatore unico + `Unknown`, partecipanti e gear killer salvati, regola "chi ha ucciso", lati `friend`/`third`, re-derivazione | test unitari ruoli/killer/lati; contratto |
| 1 | Grafici | regole di forma nel wrapper `app-chart`, niente doppio asse | spec del tema, screenshot prima/dopo |
| 2 | Fight | dettaglio fight completo (kill feed, comp per lato, chi ci uccide); componenti condivisi con battle-detail | spec fight-detail |
| 3 | Panoramica | Intel overview unica (assorbe `/guild` overview e trend), quando combattiamo, sessioni, fattori di vittoria | spec, redirect |
| 4 | Membri | tabella e dettaglio membro con armi/ruoli/morti/vita; sync statistiche di vita | spec, test sync |
| 5 | Composizioni | comp per taglia, nemiche, pannello ruoli armi | spec |
| 6 | Avversari | chi ci uccide / chi uccidiamo, rival, matchup (già esistenti) riordinati | spec |
| 7 | Alleanza | nuova pagina | spec |
| 8 | Pulizia | rimozione pagine e codice duplicati, `app-stat-card` legacy nelle pagine toccate | build, test, giro manuale |

Ogni slice è un commit (o più) indipendente sul branch `feat/albion-analytics`, verificabile da solo.

## 7. Rischi

- **Re-derivazione**: cambiare i ruoli e i killer ricalcola le statistiche salvate; i fight vecchi senza `raw` completo restano parziali (mostrare la copertura, come già fa `data_quality`).
- **Volume**: i partecipanti moltiplicano le righe per kill (≤ 4 + gruppo). Indici su `(battle_id)` e `(victim_guild)`.
- **Rate limit gameinfo**: le statistiche di vita sono 1 chiamata al giorno per gilda; nessun nuovo fetch per battaglia.
- **Pagine grandi**: `battle-detail.ts` e `fight-detail.ts` vanno spezzati prima di crescere, altrimenti ogni slice successiva costa il doppio.

## 8. Decisioni (09-12-2026)

1. Struttura del §3 confermata: Battaglie + Intel, `/guild` e `/intel/fights` assorbite con redirect.
2. Statistiche di vita: vista "Produzione" dentro Membri (switch Combattimento / Produzione sulla stessa tabella).
3. Ordine: si parte dalle slice 0 → 2 (dati giusti + grafici + dettaglio fight).

### Scostamenti in implementazione (slice 0–2)

- **§4.1 Ruoli**: `Unknown` non è un nuovo valore di `BuildRole` (che serve anche alle build create dagli utenti) ma la costante `ROLE_UNKNOWN`. `BattlePlayer.role` è stampato in lettura da `stamp_player_roles` (dettaglio battaglia e fight), mai salvato.
- **§4.2 Partecipanti**: niente tabella `battle_kill_participants` per ora. Il killer accreditato (danno massimo del lato che uccide, altrimenti ultimo colpo) va in cinque colonne `credited_*` su `battle_kills`; i partecipanti restano in `kills_json.raw`. La tabella arriva solo se una slice successiva (Avversari) deve interrogarli in SQL.
- **§4.4 Lati**: per il fight i lati sono `friendly` / `enemy` (alleanza ostile più numerosa) / `third`, calcolati in lettura da `fights::combat`. Il lato `friend` (terzi che combattono i nostri nemici) è rimandato: senza dati reali la soglia sarebbe arbitraria.
- **§4.7 Panoramica (slice 3)**: `GET /api/intel/overview` aggiunge `rhythm` (giorno UTC × ora), `sessions` (ultime 10, gap ≤ 40 min) e `win_factors` (giocatori nostri/nemici e scarto IP, vittorie contro sconfitte; la quota healer/tank resta per Composizioni). I redirect di `/guild` e `/fights/trends` sono spostati alla slice 8.
- **§4.6 Statistiche di vita (slice 4)**: la tabella `albion_member_stats` tiene solo l'ultima copia per personaggio (Albion dà totali di vita, non storici). Il worker per tenant passa ogni ora e scarica solo se la copia ha più di 20 ore, con lo stesso controllo di stato tenant della battle sync. Pesca/agricoltura/Crystal League sono salvati, nel roster si mostrano PvE, raccolta, crafting, pesca e agricoltura.
- **§4.7 Membro (slice 4)**: `IntelPlayer` aggiunge `deaths` (chi lo uccide e con cosa, dalle colonne `credited_*`, ripiego sull'ultimo colpo per le kill vecchie) e `guild_lifetime` (mediana di gilda per ogni cifra di vita).
- **§5 Componenti condivisi**: il fight ha i suoi componenti (`app-fight-sides`, `app-fight-kills`) alimentati da DTO del backend; `battle-detail` ha solo smesso di dedurre i ruoli. La migrazione del kill feed della battaglia sugli stessi componenti resta da fare (richiede lo stesso DTO risolto per la battaglia).

### Scostamenti in implementazione (slice 5–8)

- **§4.7 Composizioni (slice 5)**: `GET /api/intel/comps` aggiunge `analysis` (funzione pura `comp_analysis::analyze`): ruoli per taglia del fight, win rate per quota healer, mix di ruoli nostri/avversari, armi con il loro record (almeno 2 fight), morti per ruolo. La tabella armi → ruolo è un pannello di riferimento caricato solo all'apertura (`GET /api/intel/weapon-roles`).
- **§4.7 Avversari (slice 6)**: `GET /api/intel/killers` legge `battle_kills` (colonne `credited_*`, ripiego sull'ultimo colpo) nelle due direzioni; il lato è deciso per battaglia da `battle_player_stats.is_friendly`, quindi gli alleati contano come noi. Nessuna tabella `battle_kill_participants`: le colonne bastano. Nuovo tab "Chi ci uccide" dentro Avversari, con `intel.opponents.view`.
- **§4.7 Alleanza (slice 7)**: `GET /api/intel/alliance` usa `battle_guild_stats` (righe amiche) dei fight del periodo: per gilda presenza, record, giocatori medi, kill, fame e quota di giocatori/kill della nostra parte. "Insieme" = due o più nostre gilde nello stesso fight, così funziona anche per i tenant alleanza senza gilda propria. La storia dei tag d'alleanza e i cambi di gilda dello showcase restano fuori (servono dati che il gestionale non salva).
- **§5 Pulizia (slice 8)**: `/guild` e `/fights/trends` reindirizzano a `/intel`, `/intel/fights` a `/battles` (il tab Fight di Intel sparisce; i filtri per comp e taglia di quella lista non hanno un equivalente in Battaglie, il record per comp è in Composizioni). Dal report di gilda l'unica parte senza altra casa, le operazioni eventi (riempimento posti, ruoli scoperti, inattivi), va in Intel → Membri come pannello solo officer; economia resta in `/admin/finance`, classifiche in `/season`. Tolte 115 chiavi i18n rimaste orfane. Nessuna pagina toccata usava `app-stat-card`. Gli endpoint backend `GET /api/intel/fights` e `GET /api/fights/trends` non hanno più client e restano da rimuovere.
