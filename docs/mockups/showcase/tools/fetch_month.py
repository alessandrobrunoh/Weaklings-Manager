"""Download a month of guild battles and every battle's kill feed from the gameinfo API (EU).

Usage: python3 -I fetch_month.py <raw_dir> <guild_id> <since YYYY-MM-DD> [<extra guild id> ...]

Files already in <raw_dir> are not fetched again, so the script can be re-run to resume.
Throttled to ~1 request per DELAY seconds (default 0.8) and backs off on 429.
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

BASE = "https://gameinfo-ams.albiononline.com/api/gameinfo"
UA = "albion-stats-client/1.0"
DELAY = float(os.environ.get("DELAY", "0.8"))


def name_for(path):
    return re.sub(r"[^A-Za-z0-9]+", "_", path).strip("_") + ".json"


def get(raw, path, force=False):
    target = os.path.join(raw, name_for(path))
    if not force and os.path.exists(target) and os.path.getsize(target) > 2:
        with open(target, "rb") as fh:
            try:
                return json.load(fh)
            except ValueError:
                pass
    req = urllib.request.Request(BASE + path, headers={"User-Agent": UA, "Accept": "application/json"})
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                body = resp.read()
            with open(target, "wb") as fh:
                fh.write(body)
            time.sleep(DELAY)
            return json.loads(body)
        except urllib.error.HTTPError as err:
            if err.code in (429, 500, 502, 503, 504):
                wait = 5 + attempt * 10
                print(f"  {err.code} on {path}, waiting {wait}s", flush=True)
                time.sleep(wait)
                continue
            print(f"  {err.code} on {path}, skipped", flush=True)
            return None
        except Exception as err:  # noqa: BLE001
            print(f"  {err} on {path}, retrying", flush=True)
            time.sleep(5)
    return None


def main():
    raw, guild, since = sys.argv[1], sys.argv[2], sys.argv[3]
    extra = sys.argv[4:]
    os.makedirs(raw, exist_ok=True)
    battles = {}
    for gid in [guild, *extra]:
        offset = 0
        while True:
            # The first pages change as new battles arrive, so always refresh offset 0.
            page = get(raw, f"/battles?guildId={gid}&offset={offset}&limit=51&sort=recent", force=offset == 0)
            if not page:
                break
            for b in page:
                battles[b["id"]] = b
            oldest = page[-1]["startTime"][:10]
            print(f"{gid} offset {offset}: {len(page)} battles, oldest {oldest}", flush=True)
            if len(page) < 51 or oldest < since:
                break
            offset += 51
    wanted = [b for b in battles.values() if b["startTime"][:10] >= since]
    print(f"{len(wanted)} battles since {since}", flush=True)
    done = 0
    ours = {guild, *extra}
    def presence(b):
        return sum(1 for p in (b.get("players") or {}).values() if p.get("guildId") in ours)
    # Biggest of our battles first, so the fights that matter are ready early; small ganks come last.
    for b in sorted(wanted, key=lambda x: (-presence(x), x["startTime"])):
        kills = b.get("totalKills") or 0
        for offset in range(0, max(kills, 1), 51):
            get(raw, f"/events/battle/{b['id']}?offset={offset}&limit=51")
        done += 1
        if done % 25 == 0:
            print(f"  kill feeds: {done}/{len(wanted)}", flush=True)
    print("done", flush=True)


if __name__ == "__main__":
    main()
