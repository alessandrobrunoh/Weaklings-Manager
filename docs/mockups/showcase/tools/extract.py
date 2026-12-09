"""Turn raw Albion gameinfo responses into one compact dataset for the showcase pages.

Usage: python3 -I extract.py <raw_dir> <out_js>
Writes `window.ALBION = {...};` so pages can load it with a plain <script> (works from file://).
"""
import datetime as dt
import glob
import json
import os
import re
import sys

GUILD = "QG5EcSgfSLWGfUtr6d5AWw"
PLAYER = "XUBkSg3CTn2q3Cz3H2nEXQ"
FEATURED = [467914006, 467917344, 467605238]
TIER_WORDS = r"^(Beginner's|Novice's|Journeyman's|Adept's|Expert's|Master's|Grandmaster's|Elder's)\s+"
SINCE = "2026-11-01"
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from roles import ROLES, classify  # noqa: E402

raw = sys.argv[1]


def load(name):
    path = os.path.join(raw, name)
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:  # noqa: BLE001
        return None


def epoch(ts):
    if not ts:
        return None
    ts = ts.rstrip("Z")
    if "." in ts:
        head, frac = ts.split(".")
        ts = f"{head}.{frac[:6]}"
    return int(dt.datetime.fromisoformat(ts).replace(tzinfo=dt.timezone.utc).timestamp())


def base(item_type):
    return re.sub(r"^T\d_", "", item_type.split("@")[0]) if item_type else None


# ---------------------------------------------------------------- weapons catalogue
weapons = {}
for path in glob.glob(os.path.join(raw, "items_*_data.json")):
    d = load(os.path.basename(path))
    if not isinstance(d, dict) or d.get("itemType") != "weapon":
        continue
    b = base(d["uniqueName"])
    en = (d.get("localizedNames") or {}).get("EN-US") or b
    weapons[b] = {
        "name": re.sub(TIER_WORDS, "", en),
        "cat": d.get("categoryId"),
        "catName": d.get("categoryName"),
        "role": classify(b)[0],
        "kind": classify(b)[1],
        "sure": classify(b)[2],
        "twoH": bool(d.get("twoHanded")),
        "range": d.get("attackType"),
    }


def item(slot):
    if not slot:
        return None
    t = slot.get("Type")
    q = slot.get("Quality")
    return f"{t}|{q}" if q and q > 1 else t


def player(p, with_stats=False):
    eq = p.get("Equipment") or {}
    out = {
        "n": p.get("Name"),
        "id": p.get("Id"),
        "g": p.get("GuildName") or "",
        "gid": p.get("GuildId") or "",
        "a": p.get("AllianceName") or "",
        "ip": round(p.get("AverageItemPower") or 0),
        "w": item(eq.get("MainHand")),
        "oh": item(eq.get("OffHand")),
        "hd": item(eq.get("Head")),
        "ar": item(eq.get("Armor")),
        "sh": item(eq.get("Shoes")),
        "cp": item(eq.get("Cape")),
        "mt": item(eq.get("Mount")),
        "fd": item(eq.get("Food")),
        "pt": item(eq.get("Potion")),
        "bg": item(eq.get("Bag")),
    }
    for key in ("DamageDone", "SupportHealingDone"):
        if p.get(key):
            out["dmg" if key == "DamageDone" else "heal"] = round(p[key])
    if with_stats:
        out["kf"] = p.get("KillFame")
        out["df"] = p.get("DeathFame")
    return {k: v for k, v in out.items() if v not in (None, "")}


def event(e):
    inv = [i for i in (e["Victim"].get("Inventory") or []) if i]
    return {
        "id": e["EventId"],
        "t": epoch(e["TimeStamp"]),
        "b": e.get("BattleId") if e.get("BattleId") != e["EventId"] else None,
        "f": e.get("TotalVictimKillFame") or 0,
        "np": e.get("numberOfParticipants") or len(e.get("Participants") or []),
        "gm": e.get("groupMemberCount") or len(e.get("GroupMembers") or []),
        "area": e.get("KillArea"),
        "k": player(e["Killer"]),
        "v": player(e["Victim"]),
        "ps": [player(p) for p in (e.get("Participants") or [])],
        "grp": [p.get("Name") for p in (e.get("GroupMembers") or [])],
        "inv": sum(i.get("Count") or 1 for i in inv),
        "invT": [i["Type"] for i in sorted(inv, key=lambda i: -(i.get("Count") or 1))[:6]],
    }


def events_from(pattern):
    found = {}
    for path in glob.glob(os.path.join(raw, pattern)):
        data = load(os.path.basename(path))
        if isinstance(data, list):
            for e in data:
                if isinstance(e, dict) and "EventId" in e:
                    found[e["EventId"]] = e
    return found


guild_events = events_from("events_guildId_*.json")
member_deaths = events_from("players_*_deaths.json")
player_kills = events_from(f"players_{PLAYER}_kills.json")
player_top = events_from(f"players_{PLAYER}_topkills_*.json")
guild_top = events_from("guilds_*_top_*.json")

# ---------------------------------------------------------------- guild + members
g = load(f"guilds_{GUILD}.json") or {}
gdata = load(f"guilds_{GUILD}_data.json") or {}
alliance = load("alliances_uwZ7w5vTSWuT_OIIePDI3w.json") or {}
members = []
for m in load(f"guilds_{GUILD}_members.json") or []:
    ls = m.get("LifetimeStatistics") or {}
    gat = ls.get("Gathering") or {}
    members.append({
        "n": m["Name"], "id": m["Id"], "kf": m.get("KillFame") or 0, "df": m.get("DeathFame") or 0,
        "ratio": m.get("FameRatio"),
        "pve": ls.get("PvE") or {},
        "gat": {r: (gat.get(r) or {}).get("Total", 0) for r in ("Fiber", "Hide", "Ore", "Rock", "Wood")},
        "gatRegion": {k: v for k, v in (gat.get("All") or {}).items()},
        "craft": (ls.get("Crafting") or {}).get("Total", 0),
        "fish": ls.get("FishingFame") or 0,
        "farm": ls.get("FarmingFame") or 0,
        "crystal": ls.get("CrystalLeague") or 0,
        "seen": epoch(ls.get("Timestamp")),
    })

# ---------------------------------------------------------------- battles
battles = {}
for path in glob.glob(os.path.join(raw, "battles_guildId_*.json")):
    for b in load(os.path.basename(path)) or []:
        if not isinstance(b, dict) or b.get("startTime", "")[:10] < SINCE:
            continue
        if not any(p.get("guildId") == GUILD for p in (b.get("players") or {}).values()):
            continue
        gl = b.get("guilds") or {}
        al = b.get("alliances") or {}
        pl = b.get("players") or {}
        wk = gl.get(GUILD) or {}
        battles[b["id"]] = {
            "id": b["id"], "start": epoch(b["startTime"]), "end": epoch(b["endTime"]),
            "fame": b.get("totalFame"), "kills": b.get("totalKills"), "players": len(pl),
            "guilds": sorted(
                [{"n": x["name"], "a": x.get("alliance") or "", "k": x.get("kills", 0), "d": x.get("deaths", 0), "kf": x.get("killFame", 0)} for x in gl.values()],
                # Weaklings first, so the 25-guild cap never drops it from a big battle.
                key=lambda x: (x["n"] != "Weaklings", -(x["k"] + x["d"])),
            )[:25],
            "alliances": sorted(
                [{"n": x["name"], "k": x.get("kills", 0), "d": x.get("deaths", 0), "kf": x.get("killFame", 0)} for x in al.values()],
                key=lambda x: -(x["k"] + x["d"]),
            )[:15],
            "us": {"k": wk.get("kills", 0), "d": wk.get("deaths", 0), "kf": wk.get("killFame", 0),
                    "p": sum(1 for x in pl.values() if x.get("guildId") == GUILD)},
            "ourPlayers": sorted(
                [{"n": x["name"], "k": x.get("kills", 0), "d": x.get("deaths", 0), "kf": x.get("killFame", 0)} for x in pl.values() if x.get("guildId") == GUILD],
                key=lambda x: -x["kf"],
            ),
        }

featured = {}
for bid in FEATURED:
    detail = load(f"battles_{bid}.json")
    if not detail:
        continue
    evs = events_from(f"events_battle_{bid}_*.json")
    featured[bid] = {
        "id": bid, "start": epoch(detail["startTime"]), "end": epoch(detail["endTime"]),
        "fame": detail.get("totalFame"), "kills": detail.get("totalKills"),
        "players": [
            {"n": x["name"], "g": x.get("guildName") or "", "a": x.get("allianceName") or "", "k": x.get("kills", 0), "d": x.get("deaths", 0), "kf": x.get("killFame", 0)}
            for x in (detail.get("players") or {}).values()
        ],
        "events": sorted((event(e) for e in evs.values()), key=lambda e: e["t"]),
    }

me = load(f"players_{PLAYER}.json") or {}
out = {
    "generatedAt": int(dt.datetime.now(dt.timezone.utc).timestamp()),
    "server": "europe",
    "guild": {
        "id": GUILD, "name": g.get("Name"), "founder": g.get("FounderName"), "founderId": g.get("FounderId"),
        "founded": epoch(g.get("Founded")), "killFame": g.get("killFame"), "deathFame": g.get("DeathFame"),
        "memberCount": g.get("MemberCount"),
        "overall": gdata.get("overall"),
        "topPlayers": [{"n": p["Name"], "kf": p["KillFame"], "df": p["DeathFame"], "ratio": p["FameRatio"], "kills": p.get("totalKills")} for p in gdata.get("topPlayers") or []],
    },
    "alliance": {"name": alliance.get("AllianceName"), "tag": alliance.get("AllianceTag"), "founder": alliance.get("FounderName"),
                  "founded": epoch(alliance.get("Founded")), "players": alliance.get("NumPlayers"),
                  "guilds": [x["Name"] for x in alliance.get("Guilds") or []]},
    "allianceGuildIds": [x["Id"] for x in alliance.get("Guilds") or []],
    "me": {"id": PLAYER, "name": me.get("Name"), "kf": me.get("KillFame"), "df": me.get("DeathFame"), "ratio": me.get("FameRatio"), "avatar": me.get("Avatar")},
    "members": members,
    "weapons": weapons,
    "roles": {k: list(v) for k, v in ROLES.items()},
    "events": sorted((event(e) for e in guild_events.values()), key=lambda e: e["t"]),
    # /players/{id}/deaths also returns deaths from a member's previous guilds: keep ours, this month.
    "deaths": sorted((event(e) for e in member_deaths.values()
                      if (e["Victim"].get("GuildId") == GUILD and e["TimeStamp"][:10] >= SINCE)), key=lambda e: e["t"]),
    "playerKills": [event(e) for e in player_kills.values()],
    "playerTopKills": sorted((event(e) for e in player_top.values()), key=lambda e: -e["f"]),
    "guildTopKills": sorted((event(e) for e in guild_top.values()), key=lambda e: -e["f"])[:60],
    "battles": sorted(battles.values(), key=lambda b: b["start"]),
    "featured": featured,
}

with open(sys.argv[2], "w", encoding="utf-8") as fh:
    fh.write("// Snapshot of the official Albion Online gameinfo API (Europe), generated for the showcase.\n")
    fh.write("window.ALBION = ")
    json.dump(out, fh, separators=(",", ":"), ensure_ascii=False)
    fh.write(";\n")

print("members", len(members), "weapons", len(weapons), "events", len(out["events"]), "deaths", len(out["deaths"]),
      "battles", len(out["battles"]), "featured", {k: len(v["events"]) for k, v in featured.items()},
      "guildTop", len(out["guildTopKills"]), "size", os.path.getsize(sys.argv[2]))
