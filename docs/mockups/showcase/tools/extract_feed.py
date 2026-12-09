"""Build feed.js: every battle of the month with full rosters, sides, kill feed and fight grouping.

Usage: python3 -I extract_feed.py <raw_dir> <out_js> [since YYYY-MM-DD]

window.ALBION_FEED = {
  since, guildId, allianceGuildIds,
  items:   [item string]              (gear is stored as an index into this list, -1 = none)
  guilds:  [[name, alliance]]
  players: [[name, id]]
  roles:   {weapon base: [role, kind, sure]}
  battles: [{id, s, e, fame, kills, fight,
             g: [[guild, kills, deaths, killFame, players, side, alliance tag in this battle]],   side: u a f e t
             r: [[player, guild, kills, deaths, killFame, ip, w, oh, hd, ar, sh, cp, mt, dmg, heal, seen]],
             x: [[sec, killer, victim, fame, killerIp, victimIp, topDamage, topShare, [[player, dmg, heal]], groupSize, victimW, killerW]]}]
  fights:  [{id, b: [battle ids], s, e}]
  allianceMembers: [[name, guild, killFame, deathFame, pve, gathering, crafting]]
}
side: "u" = Weaklings, "a" = same alliance, "e" = exchanged kills with us/ally,
      "f" = fought only our enemies (unofficial friend), "t" = third party.
"""
import datetime as dt
import glob
import json
import os
import re
import sys
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from roles import ROLES  # noqa: E402

GUILD = "QG5EcSgfSLWGfUtr6d5AWw"
ALLY_GUILDS = {"5g2MgmUjSjqE97RvsmO9CQ"}  # Schizophrenics (MASSA)
raw, out_path = sys.argv[1], sys.argv[2]
since = sys.argv[3] if len(sys.argv) > 3 else "2026-11-01"


def load(path):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:  # noqa: BLE001
        return None


def epoch(ts):
    ts = ts.rstrip("Z")
    if "." in ts:
        head, frac = ts.split(".")
        ts = f"{head}.{frac[:6]}"
    return int(dt.datetime.fromisoformat(ts).replace(tzinfo=dt.timezone.utc).timestamp())


items, item_ix = [], {}
guilds, guild_ix = [], {}
players, player_ix = [], {}


def item(slot):
    if not slot or not slot.get("Type"):
        return -1
    q = slot.get("Quality") or 1
    key = f"{slot['Type']}|{q}" if q > 1 else slot["Type"]
    if key not in item_ix:
        item_ix[key] = len(items)
        items.append(key)
    return item_ix[key]


def guild(gid, name, alliance):
    key = gid or f"name:{name}"
    if key not in guild_ix:
        guild_ix[key] = len(guilds)
        guilds.append([name or "", alliance or ""])
    elif alliance and not guilds[guild_ix[key]][1]:
        guilds[guild_ix[key]][1] = alliance
    return guild_ix[key]


def player(pid, name):
    if pid not in player_ix:
        player_ix[pid] = len(players)
        players.append([name, pid])
    return player_ix[pid]


# ---------------------------------------------------------------- battles
battle_list = {}
for path in glob.glob(os.path.join(raw, "battles_guildId_*.json")):
    for b in load(path) or []:
        if isinstance(b, dict) and b.get("startTime", "")[:10] >= since:
            battle_list[b["id"]] = b

kill_feeds = defaultdict(dict)
for path in glob.glob(os.path.join(raw, "events_battle_*.json")):
    m = re.match(r"events_battle_(\d+)_", os.path.basename(path))
    data = load(path)
    if m and isinstance(data, list):
        for e in data:
            if isinstance(e, dict) and "EventId" in e:
                kill_feeds[int(m.group(1))][e["EventId"]] = e

GEAR = ("MainHand", "OffHand", "Head", "Armor", "Shoes", "Cape", "Mount")
battles = []
for bid, b in sorted(battle_list.items(), key=lambda kv: kv[1]["startTime"]):
    start, end = epoch(b["startTime"]), epoch(b["endTime"])
    feed = sorted(kill_feeds.get(bid, {}).values(), key=lambda e: e["TimeStamp"])

    # Gear, item power, damage and healing per player, from every appearance in the kill feed.
    gear, ip, dmg, heal, seen = {}, {}, Counter(), Counter(), Counter()
    def note(p, when, weight):
        pid = p.get("Id")
        if not pid:
            return
        eq = p.get("Equipment") or {}
        if (eq.get("MainHand") or {}).get("Type"):
            prev = gear.get(pid)
            if not prev or weight >= prev[0]:
                gear[pid] = (weight, [item(eq.get(s)) for s in GEAR])
        if p.get("AverageItemPower"):
            ip[pid] = round(p["AverageItemPower"])
        seen[pid] += 1
    for e in feed:
        when = epoch(e["TimeStamp"])
        note(e["Victim"], when, 3)  # victim gear is exact at the moment of death
        note(e["Killer"], when, 2)
        for p in e.get("Participants") or []:
            note(p, when, 2)
            dmg[p.get("Id")] += p.get("DamageDone") or 0
            heal[p.get("Id")] += p.get("SupportHealingDone") or 0
        for p in e.get("GroupMembers") or []:
            note(p, when, 1)

    # Guild index per battle player (battle list is the authority for who was there).
    gl = b.get("guilds") or {}
    our_alliance = (gl.get(GUILD) or {}).get("alliance") or ""
    if not our_alliance:
        for gid in ALLY_GUILDS:
            our_alliance = our_alliance or (gl.get(gid) or {}).get("alliance") or ""
    g_of = {}
    for gid, x in gl.items():
        g_of[gid] = guild(gid, x.get("name"), x.get("alliance"))
    weaklings_here = GUILD in gl
    def side_seed(gid):
        if gid == GUILD:
            return "u"
        alliance = (gl.get(gid) or {}).get("alliance") or ""
        if our_alliance and alliance == our_alliance:
            return "a"
        # Without Weaklings on the board, the alliance guild itself is the point of view.
        if not weaklings_here and gid in ALLY_GUILDS:
            return "a"
        return None
    side = {gid: side_seed(gid) for gid in gl}
    friendly = {gid for gid, s in side.items() if s in ("u", "a")}
    pairs = [((e["Killer"].get("GuildId") or ""), (e["Victim"].get("GuildId") or "")) for e in feed]
    enemies = set()
    for k, v in pairs:
        if k in friendly and v and v not in friendly:
            enemies.add(v)
        if v in friendly and k and k not in friendly:
            enemies.add(k)
    for gid in gl:
        if side[gid]:
            continue
        if gid in enemies:
            side[gid] = "e"
        # A friend actively killed our enemies (2+ times) and never traded kills with us. Being killed by our
        # enemies alone is not enough: in a big brawl the enemy kills every third party too.
        elif sum(1 for k, v in pairs if k == gid and v in enemies) >= 2 and not any(
                (k == gid and v in friendly) or (v == gid and k in friendly) for k, v in pairs):
            side[gid] = "f"
        else:
            side[gid] = "t"

    pl = b.get("players") or {}
    roster = []
    for pid, x in pl.items():
        gid = x.get("guildId") or ""
        if gid and gid not in g_of:
            g_of[gid] = guild(gid, x.get("guildName"), x.get("allianceName"))
        gw = gear.get(pid, (0, [-1] * len(GEAR)))[1]
        roster.append([player(pid, x.get("name")), g_of.get(gid, -1), x.get("kills", 0), x.get("deaths", 0),
                       x.get("killFame", 0), ip.get(pid, 0), *gw, round(dmg.get(pid, 0)), round(heal.get(pid, 0)), seen.get(pid, 0)])

    kills = []
    for e in feed:
        k, v = e["Killer"], e["Victim"]
        parts = [p for p in (e.get("Participants") or []) if p.get("Id")]
        total = sum(p.get("DamageDone") or 0 for p in parts)
        # Participants (max 4) mix both sides and include healers: only damage dealers on the killer's side count.
        def same_side(p):
            if k.get("AllianceId"):
                return p.get("AllianceId") == k["AllianceId"]
            return bool(k.get("GuildId")) and p.get("GuildId") == k["GuildId"]
        dealers = [p for p in parts if (p.get("DamageDone") or 0) > 0
                   and (p.get("DamageDone") or 0) >= (p.get("SupportHealingDone") or 0) and (same_side(p) or p.get("Id") == k.get("Id"))]
        top = max(dealers, key=lambda p: p.get("DamageDone") or 0, default=k)
        kills.append([
            epoch(e["TimeStamp"]) - start,
            player(k["Id"], k["Name"]), player(v["Id"], v["Name"]),
            e.get("TotalVictimKillFame") or 0,
            round(k.get("AverageItemPower") or 0), round(v.get("AverageItemPower") or 0),
            player(top["Id"], top["Name"]), round((top.get("DamageDone") or 0) / total, 2) if total else 1,
            [[player(p["Id"], p["Name"]), round(p.get("DamageDone") or 0), round(p.get("SupportHealingDone") or 0)] for p in parts],
            e.get("groupMemberCount") or len(e.get("GroupMembers") or []),
            item((v.get("Equipment") or {}).get("MainHand")), item((k.get("Equipment") or {}).get("MainHand")),
        ])
        for who in (k, v):  # make sure kill-feed players missing from the battle roster still resolve a guild
            if who.get("GuildId") and who["GuildId"] not in g_of:
                g_of[who["GuildId"]] = guild(who["GuildId"], who.get("GuildName"), who.get("AllianceName"))

    gstats = []
    for gid, x in gl.items():
        gstats.append([g_of[gid], x.get("kills", 0), x.get("deaths", 0), x.get("killFame", 0),
                       sum(1 for p in pl.values() if p.get("guildId") == gid), side[gid], x.get("alliance") or ""])
    battles.append({"id": bid, "s": start, "e": end, "fame": b.get("totalFame") or 0, "kills": b.get("totalKills") or 0,
                    "g": sorted(gstats, key=lambda r: -(r[4] * 1000 + r[1] + r[2])), "r": roster, "x": kills,
                    "_pids": {pid for pid in pl}, "_enemy": {gid for gid, s in side.items() if s == "e"}})

# ---------------------------------------------------------------- fights: battleboards of the same fight
parent = list(range(len(battles)))
def find(i):
    while parent[i] != i:
        parent[i] = parent[parent[i]]
        i = parent[i]
    return i
for i, a in enumerate(battles):
    for j in range(i + 1, len(battles)):
        b = battles[j]
        if b["s"] > a["e"] + 240:
            break
        shared = len(a["_pids"] & b["_pids"])
        small = min(len(a["_pids"]), len(b["_pids"])) or 1
        if shared >= max(2, 0.2 * small) or (len(a["_enemy"] & b["_enemy"]) and shared >= 1):
            parent[find(j)] = find(i)
groups = defaultdict(list)
for i, b in enumerate(battles):
    groups[find(i)].append(b)
fights = []
for members in groups.values():
    fid = members[0]["id"]
    for b in members:
        b["fight"] = fid
    fights.append({"id": fid, "b": [b["id"] for b in members], "s": min(b["s"] for b in members), "e": max(b["e"] for b in members)})
for b in battles:
    del b["_pids"], b["_enemy"]

alliance_members = []
for gid, name in ((GUILD, "Weaklings"), *((g, None) for g in ALLY_GUILDS)):
    info = load(os.path.join(raw, f"guilds_{gid}.json")) or {}
    for m in load(os.path.join(raw, f"guilds_{gid}_members.json")) or []:
        ls = m.get("LifetimeStatistics") or {}
        alliance_members.append([m["Name"], name or info.get("Name") or "", m.get("KillFame") or 0, m.get("DeathFame") or 0,
                                 (ls.get("PvE") or {}).get("Total", 0), ((ls.get("Gathering") or {}).get("All") or {}).get("Total", 0),
                                 (ls.get("Crafting") or {}).get("Total", 0)])

out = {
    "since": since, "guildId": GUILD, "allianceGuildIds": sorted(ALLY_GUILDS),
    "items": items, "guilds": guilds, "players": players,
    "roles": {k: list(v) for k, v in ROLES.items()},
    "battles": battles, "fights": sorted(fights, key=lambda f: f["s"]),
    "allianceMembers": alliance_members,
}
with open(out_path, "w", encoding="utf-8") as fh:
    fh.write("// Month of battles from the official Albion Online gameinfo API (Europe): rosters, sides, kill feed, fights.\n")
    fh.write("window.ALBION_FEED = ")
    json.dump(out, fh, separators=(",", ":"), ensure_ascii=False)
    fh.write(";\n")

multi = sum(1 for f in fights if len(f["b"]) > 1)
print("battles", len(battles), "with feed", sum(1 for b in battles if b["x"]), "fights", len(fights), "multi-board", multi,
      "players", len(players), "guilds", len(guilds), "items", len(items), "size", os.path.getsize(out_path))
