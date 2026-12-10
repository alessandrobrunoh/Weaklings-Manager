# Showcase data

`data.js` is a snapshot of the official Albion Online gameinfo API (Europe server,
`https://gameinfo-ams.albiononline.com/api/gameinfo`) for the guild Weaklings and the
player Galvdon. The pages read it through `window.ALBION`.

## Refresh

```sh
RAW=/tmp/albion-raw
G=QG5EcSgfSLWGfUtr6d5AWw      # Weaklings
P=XUBkSg3CTn2q3Cz3H2nEXQ      # Galvdon

# guild, members, player, battles, kill feed (the API rate-limits around ~40 fast calls: keep DELAY ≥ 0.9)
DELAY=0.9 python3 -I probe.py $RAW "/guilds/$G" "/guilds/$G/members" "/guilds/$G/data" \
  "/alliances/uwZ7w5vTSWuT-OIIePDI3w" "/players/$P" "/players/$P/kills" "/players/$P/deaths" \
  "/players/$P/topkills?range=month&offset=0&limit=11" "/guilds/$G/top?range=month&offset=0&limit=50" \
  "/battles?guildId=$G&range=week&offset=0&limit=51&sort=recent" \
  "/battles?guildId=$G&range=month&offset=0&limit=51&sort=totalFame" \
  $(for o in $(seq 0 51 918); do echo "/events?guildId=$G&limit=51&offset=$o"; done)
# then: /players/<id>/deaths for every member, /battles/<id> + /events/battle/<id>?offset=&limit=51
# for the featured battles, /items/<TYPE>/data for every main-hand weapon seen (category -> role)

python3 -I extract.py $RAW ../data.js
```

## feed.js: a month of battles with rosters, sides, kill feed and fights

```sh
RAW=$HOME/albion-raw          # keep it out of /tmp: a reboot wipes it, and a full month takes ~1–2 hours
SZ=5g2MgmUjSjqE97RvsmO9CQ     # Schizophrenics (MASSA)
DELAY=1.0 python3 -I fetch_month.py $RAW $G 2026-11-01 $SZ   # resumable; biggest battles of ours first
python3 -I extract_feed.py $RAW ../feed.js 2026-11-01
python3 -I extract.py $RAW ../data.js                          # data.js also reads the month's battles
```

- Pages read it through `feed-lib.js` (`window.FX`): battleboards merged into fights, sides
  (Weaklings / alliance / friends / enemies / third parties), comps, per-player stats.
- `roles.py` is the weapon-by-weapon ZvZ role table used everywhere (see the "Ruoli armi" page).
- Who killed = the damage dealer with most damage on the killer's side. The API "Killer" is only the
  last hit, and the participant list (max 4) mixes both sides and healers.
- The current `feed.js` has the kill feed for 834 of 1,428 battles: every battle with 3+ of ours,
  plus part of the small ones.

## What the API gives (and what it does not)

- `/events?guildId=` returns the guild's **kills** (deaths are almost absent): deaths come from
  `/players/<id>/deaths`, which keeps only the last 10 per player.
- Kill events carry full equipment (with quality), item power, participants with damage and
  healing, group members, victim inventory, battle id and kill area.
- Member lifetime statistics: PvE fame by region, gathering by resource and region, crafting,
  fishing, farming, crystal league, kill/death fame.
- Empty today: `/players/statistics`, `/events/playerfame`, `/events/guildfame`,
  `/events/playerweaponfame`, `/matches/crystal`, `/guildmatches/*`.
- `/guilds/<id>/data` is cached by the API and can show an old alliance.
- Item icons: `https://render.albiononline.com/v1/item/<TYPE>.png?quality=<q>&size=<px>`.
