"""Do LPs in tokenized-stock pools lose money at market-session boundaries?

Pool: Uniswap v4 SPY/USDG on Robinhood Chain (SPY stock token vs Paxos Global Dollar), found by discover.py.
For every swap, the LP's P&L one hour later: the LP's token flows from that swap (fee included, since the fee is inside
the input amount) marked at the pool's own price 60 minutes on. Negative = the trade was informed (adverse selection).
Swaps are bucketed by New York market session, because a 24/7 stock token has no reference price while the stock
market is shut. Block times come from interpolating sampled block timestamps.
"""
import bisect, json, os, sys, time, urllib.request, urllib.error
from collections import defaultdict
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

R = "https://rpc.mainnet.chain.robinhood.com"
PM = "0x8366a39cc670b4001a1121b8f6a443a643e40951"
SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f"
POOL = sys.argv[1] if len(sys.argv) > 1 else None
DAYS = int(sys.argv[2]) if len(sys.argv) > 2 else 60
NY = ZoneInfo("America/New_York")
HORIZON = 3600


def call(m, p):
    b = json.dumps({"jsonrpc": "2.0", "id": 1, "method": m, "params": p}).encode()
    for attempt in range(9):
        try:
            r = json.load(urllib.request.urlopen(urllib.request.Request(R, data=b, headers={"Content-Type": "application/json", "User-Agent": "faulo-research"}), timeout=120))
            break
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError):
            if attempt == 8: raise
            time.sleep(2 ** attempt)
    time.sleep(0.2)
    if "error" in r: raise RuntimeError(r["error"])
    return r["result"]


def logs(lo, hi):
    try:
        return call("eth_getLogs", [{"address": PM, "fromBlock": hex(lo), "toBlock": hex(hi), "topics": [SWAP, POOL]}])
    except RuntimeError as e:
        if not any(k in str(e) for k in ("exceeds", "spans", "timed out")) or hi - lo < 10: raise
        mid = (lo + hi) // 2
        return logs(lo, mid) + logs(mid + 1, hi)


def session(ts):
    """NY market session for a unix timestamp."""
    d = datetime.fromtimestamp(ts, timezone.utc).astimezone(NY)
    wd, minutes = d.weekday(), d.hour * 60 + d.minute
    if wd == 5 or (wd == 4 and minutes >= 20 * 60) or (wd == 6 and minutes < 20 * 60):
        return "weekend (no reference)"
    if wd == 6 and minutes < 21 * 60:
        return "reopen: Sun 20:00-21:00"
    if wd < 5 and 9 * 60 + 30 <= minutes < 10 * 60 + 30:
        return "regular open: 9:30-10:30"
    if wd < 5 and 10 * 60 + 30 <= minutes < 16 * 60:
        return "regular hours"
    if wd < 5 and (4 * 60 <= minutes < 9 * 60 + 30 or 16 * 60 <= minutes < 20 * 60):
        return "extended hours"
    return "overnight (24/5)"


def main():
    cache = f"swaps_{POOL[:10]}_{DAYS}.json"
    head = int(call("eth_blockNumber", []), 16)
    if os.path.exists(cache):
        data = json.load(open(cache))
    else:
        # ~0.113 s/block measured; a little extra to cover the window
        start = head - int(DAYS * 86400 / 0.11)
        swaps = []
        lo = start
        while lo <= head:
            hi = min(lo + 1_999_999, head)
            swaps += logs(lo, hi)
            print(f"\r{len(swaps)} swaps to block {hi}", end="", flush=True)
            lo = hi + 1
        print()
        # Timestamps: sample a block every 150k blocks and interpolate.
        samples = {}
        for b in list(range(start, head, 150_000)) + [head]:
            samples[b] = int(call("eth_getBlockByNumber", [hex(b), False])["timestamp"], 16)
        data = {"swaps": [[int(l["blockNumber"], 16), int(l["logIndex"], 16), l["data"]] for l in swaps], "samples": samples}
        json.dump(data, open(cache, "w"))

    sb = sorted((int(k), v) for k, v in data["samples"].items())
    bs = [b for b, _ in sb]

    def ts(block):
        i = bisect.bisect_right(bs, block)
        if i == 0: return sb[0][1]
        if i == len(sb): return sb[-1][1]
        (b0, t0), (b1, t1) = sb[i - 1], sb[i]
        return t0 + (t1 - t0) * (block - b0) / (b1 - b0)

    meta = next(p for p in json.load(open("pools.json")) if p["pool"] == POOL)
    d0, d1 = meta["dec0"], meta["dec1"]
    rows = []
    for block, li, d in sorted(data["swaps"]):
        w = [int(d[2 + 64 * i: 2 + 64 * (i + 1)], 16) for i in range(6)]
        a0 = w[0] - (1 << 256) if w[0] >= 1 << 255 else w[0]
        a1 = w[1] - (1 << 256) if w[1] >= 1 << 255 else w[1]
        price = (w[2] / 2 ** 96) ** 2 * 10 ** (d0 - d1)  # currency1 per currency0, human units
        rows.append((ts(block), -a0 / 10 ** d0, -a1 / 10 ** d1, price, w[5]))
    times = [r[0] for r in rows]

    agg = defaultdict(lambda: [0, 0.0, 0.0, 0.0])  # swaps, volume, lp pnl at horizon, fees
    for t, lp0, lp1, price, fee in rows:
        j = bisect.bisect_right(times, t + HORIZON) - 1
        if times[-1] < t + HORIZON:
            continue  # not enough future to mark
        later = rows[j][3]
        vol = abs(lp1) if abs(lp1) > 0 else abs(lp0) * price
        pnl = lp1 + lp0 * later
        g = agg[session(t)]
        g[0] += 1; g[1] += vol; g[2] += pnl; g[3] += vol * fee / 1e6

    span = (times[-1] - times[0]) / 86400
    print(f"\n{meta['sym0']}/{meta['sym1']}  fee {meta['fee']} pips  {len(rows):,} swaps over {span:.1f} days  "
          f"price {rows[0][3]:,.2f} -> {rows[-1][3]:,.2f} {meta['sym1']}")
    print(f"{'session':28s} {'swaps':>8s} {'volume':>14s} {'LP P&L @1h':>14s} {'per $10k vol':>13s} {'fees':>11s}")
    total = [0, 0.0, 0.0, 0.0]
    for name in ["regular open: 9:30-10:30", "regular hours", "extended hours", "overnight (24/5)", "weekend (no reference)", "reopen: Sun 20:00-21:00"]:
        n, v, p, f = agg.get(name, [0, 0, 0, 0])
        total = [total[0] + n, total[1] + v, total[2] + p, total[3] + f]
        print(f"{name:28s} {n:8,d} {v:14,.0f} {p:14,.0f} {1e4 * p / v if v else 0:13.2f} {f:11,.0f}")
    print(f"{'all':28s} {total[0]:8,d} {total[1]:14,.0f} {total[2]:14,.0f} {1e4 * total[2] / total[1]:13.2f} {total[3]:11,.0f}")
    json.dump({k: v for k, v in agg.items()}, open(f"sessions_{POOL[:10]}.json", "w"), indent=1)


if __name__ == "__main__":
    main()
