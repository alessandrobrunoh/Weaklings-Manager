"""Probe the official Albion gameinfo API (EU) and save raw JSON responses.

Usage: python3 -I probe.py <out_dir> <path> [<path> ...]
Each path is relative to /api/gameinfo. Output file name is derived from the path.
"""
import json
import os
import re
import sys
import time
import urllib.request

BASE = "https://gameinfo-ams.albiononline.com/api/gameinfo"
UA = "albion-stats-client/1.0"


def fetch(path):
    req = urllib.request.Request(BASE + path, headers={"User-Agent": UA, "Accept": "application/json"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=40) as resp:
                return resp.status, resp.read()
        except urllib.error.HTTPError as err:
            if err.code in (429, 502, 503, 504) and attempt < 2:
                time.sleep(2 + attempt * 3)
                continue
            return err.code, err.read()
        except Exception as err:  # noqa: BLE001
            if attempt < 2:
                time.sleep(2)
                continue
            return 0, str(err).encode()
    return 0, b""


def main():
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    for path in sys.argv[2:]:
        status, body = fetch(path)
        name = re.sub(r"[^A-Za-z0-9]+", "_", path).strip("_") + ".json"
        with open(os.path.join(out, name), "wb") as fh:
            fh.write(body)
        shape = ""
        try:
            data = json.loads(body)
            if isinstance(data, list):
                shape = f"list[{len(data)}]"
            elif isinstance(data, dict):
                shape = "dict{" + ",".join(list(data.keys())[:8]) + "}"
        except Exception:  # noqa: BLE001
            shape = "non-json"
        print(f"{status} {len(body):>8}  {shape:<60} {path}", flush=True)
        time.sleep(float(os.environ.get("DELAY", "0.35")))


if __name__ == "__main__":
    main()
