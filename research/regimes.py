"""Is LP loss concentrated in identifiable conditions?

For every swap in the year of Uniswap v4 ETH/USDC data: the LP's P&L one hour later (the swap's LP-side flows, fee
included, marked at the pool price an hour on), bucketed by (a) trailing one-hour realised volatility, known at swap
time, and (b) UTC hour of day. If losses concentrate in a recognisable regime, liquidity that steps aside in that regime
keeps most of the fees and avoids most of the loss. If they are spread evenly, no curation rule can dodge them.
"""
import bisect, json, math, os
from collections import defaultdict

DATA = os.path.join(os.path.dirname(__file__), "data")
meta = json.load(open(os.path.join(DATA, "latest.json")))
swaps = json.load(open(os.path.join(DATA, f"swap_{meta['tag']}.json")))


def word(d, i):
    return int(d[2 + 64 * i: 2 + 64 * (i + 1)], 16)


def s(v):
    return v - (1 << 256) if v >= 1 << 255 else v


# Ethereum: 12-second slots; block -> time relative to the window start is exact enough for 1-hour horizons.
rows = []
for e in sorted(swaps, key=lambda e: (int(e["blockNumber"], 16), int(e["logIndex"], 16))):
    d = e["data"]
    b = int(e["blockNumber"], 16)
    t = (b - meta["start"]) * 12
    price = (word(d, 2) / 2 ** 96) ** 2 * 1e12
    lp0, lp1 = -s(word(d, 0)) / 1e18, -s(word(d, 1)) / 1e6
    rows.append((t, lp0, lp1, price, word(d, 5)))
times = [r[0] for r in rows]
prices = [r[3] for r in rows]

H = 3600
out = []
for i, (t, lp0, lp1, price, fee) in enumerate(rows):
    j = bisect.bisect_right(times, t + H) - 1
    if times[-1] < t + H:
        break
    k = bisect.bisect_left(times, t - H)
    vol = abs(math.log(price / prices[k])) if k < i else 0.0  # trailing 1h absolute move, known at swap time
    notional = abs(lp1)
    out.append((vol, (meta["start"] * 12 + t) // 3600 % 24, notional, lp1 + lp0 * prices[j], notional * fee / 1e6))

# (a) by trailing-volatility quintile
out_sorted = sorted(out, key=lambda r: r[0])
n = len(out_sorted)
print(f"{n:,} swaps, ${sum(r[2] for r in out):,.0f} volume, LP P&L at 1h ${sum(r[3] for r in out):,.0f}\n")
print("trailing 1h move quintile   share of volume   LP P&L @1h      per $10k   share of loss")
total_loss = sum(min(0, r[3]) for r in out) or -1
for q in range(5):
    part = out_sorted[q * n // 5:(q + 1) * n // 5]
    v = sum(r[2] for r in part); p = sum(r[3] for r in part)
    lo, hi = part[0][0], part[-1][0]
    print(f"Q{q + 1} ({lo * 100:5.2f}%-{hi * 100:5.2f}%)      {v / sum(r[2] for r in out):8.1%}   {p:14,.0f}   {1e4 * p / v:9.2f}   {sum(min(0, r[3]) for r in part) / total_loss:8.1%}")

# (b) by UTC hour
by_hour = defaultdict(lambda: [0.0, 0.0])
for vol, h, v, p, f in out:
    by_hour[h][0] += v; by_hour[h][1] += p
print("\nworst and best UTC hours (per $10k of volume):")
ranked = sorted(by_hour.items(), key=lambda kv: kv[1][1] / kv[1][0])
for h, (v, p) in ranked[:4] + ranked[-4:]:
    print(f"  {int(h):02d}:00  {1e4 * p / v:8.2f}   volume ${v:,.0f}")
