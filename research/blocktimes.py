"""Real timestamps for the study window. The older scripts assume 12 s per block, which is fine for a one-hour markout
but drifts by 1.5 days over the year (missed slots). Matching a swap to the exchange price of its minute needs the
real time, so this samples every 100th block's timestamp and interpolates (residual error: about 12 s).

    python3 blocktimes.py      # writes data/blocktimes.json
"""
import json, os, time, urllib.request

DATA = os.path.join(os.path.dirname(__file__), "data")
RPCS = ["https://ethereum-rpc.publicnode.com", "https://rpc.mevblocker.io"]
STEP = 100


def batch(blocks):
    """Timestamps for these blocks. Endpoints sometimes answer part of a batch: keep what came back, ask again for the rest."""
    got = {}
    for attempt in range(8):
        for url in RPCS:
            todo = [b for b in blocks if b not in got]
            if not todo:
                return got
            body = json.dumps([{"jsonrpc": "2.0", "id": i, "method": "eth_getBlockByNumber", "params": [hex(b), False]} for i, b in enumerate(todo)]).encode()
            try:
                req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json", "User-Agent": "research"})
                for r in json.load(urllib.request.urlopen(req, timeout=60)):
                    if isinstance(r, dict) and r.get("result"):
                        got[int(r["result"]["number"], 16)] = int(r["result"]["timestamp"], 16)
            except Exception:
                pass
        if len(got) < len(blocks):
            time.sleep(min(2 ** attempt, 8))
    if len(got) < len(blocks):
        raise RuntimeError(f"could not fetch {blocks[0]}..{blocks[-1]}")
    return got


def load():
    """Block number -> unix time, by linear interpolation between samples."""
    import bisect
    s = json.load(open(os.path.join(DATA, "blocktimes.json")))
    bs = sorted(int(b) for b in s)
    ts = [s[str(b)] for b in bs]

    def at(b):
        i = min(max(bisect.bisect_right(bs, b) - 1, 0), len(bs) - 2)
        return ts[i] + (ts[i + 1] - ts[i]) * (b - bs[i]) / (bs[i + 1] - bs[i])

    return at


if __name__ == "__main__":
    meta = json.load(open(os.path.join(DATA, "latest.json")))
    path = os.path.join(DATA, "blocktimes.json")
    have = json.load(open(path)) if os.path.exists(path) else {}
    want = [b for b in range(meta["start"], meta["head"] + 1, STEP) if str(b) not in have]
    if str(meta["head"]) not in have:
        want.append(meta["head"])
    for i in range(0, len(want), 100):
        have.update({str(k): v for k, v in batch(want[i : i + 100]).items()})
        if i % 1000 == 0:
            json.dump(have, open(path, "w"))
            print(f"  {len(have):,} blocks", end="\r", flush=True)
        time.sleep(0.2)
    json.dump(have, open(path, "w"))
    print(f"{len(have):,} block timestamps")
