"""Is LP capital misallocated across venues, and does the gap persist long enough to act on?

Same pair (ETH/USDC, Ethereum), four venues: Uniswap v4 vanilla 0.05%, v4 VolatilePair (dynamic), v3 0.05%, v3 0.30%.
For each swap, the LP side's flows (net of that venue's protocol cut) marked at that venue's price one hour later,
divided by the venue's active liquidity: the result of one unit of in-range liquidity. Liquidity units are comparable
across pools of the same pair, so the same position earns exactly this in whichever venue it sits.

Then the allocator question: each week, would last week's best venue have beaten staying put?

Conventions differ and are handled per venue:
  v4: amounts from the swapper's side (negative = paid in), currency0 = ETH, currency1 = USDC.
  v3: amounts from the pool's side (positive = paid in), token0 = USDC, token1 = WETH, so price is inverted.
  Protocol cut of the LP fee: v4 vanilla 125 of 625 pips; VolatilePair none; v3 0.05% one quarter; v3 0.30% one sixth.
"""
import bisect, json, os
from collections import defaultdict
from fetch import logs, rpc
from lp import decode_swap, lp_flows

DATA = os.path.join(os.path.dirname(__file__), "data")
meta = json.load(open(os.path.join(DATA, "latest.json")))
HEAD = meta["head"]
DAYS = 120
START = HEAD - DAYS * 7200
T_V3 = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67"
V3 = {"v3 0.05%": ("0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640", 500, 4), "v3 0.30%": ("0x8ad599c3A0ff1De082011EFDDc58f1908eb6e6D8", 3000, 6)}


def s256(v):
    return v - (1 << 256) if v >= 1 << 255 else v


def v3_rows(name):
    addr, fee, denom = V3[name]
    path = os.path.join(DATA, f"v3_{addr[:10]}_{START}_{HEAD}.json")
    if not os.path.exists(path):
        raw = logs(addr, [T_V3], START, HEAD)
        compact = [[int(e["blockNumber"], 16), int(e["logIndex"], 16), e["data"]] for e in raw]
        json.dump(compact, open(path, "w"))
    rows = []
    for b, li, d in sorted(json.load(open(path))):
        a_usdc, a_weth = s256(int(d[2:66], 16)), s256(int(d[66:130], 16))
        sqrtp, liq = int(d[130:194], 16), int(d[194:258], 16)
        price = 1e12 / ((sqrtp / 2 ** 96) ** 2)  # USDC per ETH
        cut = fee / 1e6 / denom  # protocol's share of the input, per unit of input
        lp_usdc = a_usdc - (a_usdc * cut if a_usdc > 0 else 0)
        lp_weth = a_weth - (a_weth * cut if a_weth > 0 else 0)
        rows.append((b, lp_weth / 1e18, lp_usdc / 1e6, price, liq, abs(a_usdc) / 1e6))
    return rows


def v4_rows(events, protocol_cut):
    rows = []
    for e in sorted(events, key=lambda e: (int(e["blockNumber"], 16), int(e["logIndex"], 16))):
        a0, a1, sqrtp, liq, _, fee = decode_swap(e)
        b = int(e["blockNumber"], 16)
        if b < START:
            continue
        r0, r1 = lp_flows(a0, a1, fee) if protocol_cut else (-a0, -a1)
        rows.append((b, r0 / 1e18, r1 / 1e6, (sqrtp / 2 ** 96) ** 2 * 1e12, liq, abs(a1) / 1e6))
    return rows


def per_liquidity(rows):
    """Per swap: (block, LP P&L one hour on per unit of active liquidity, volume, liquidity)."""
    blocks = [r[0] for r in rows]
    out = []
    for i, (b, lp_eth, lp_usdc, price, liq, vol) in enumerate(rows):
        j = bisect.bisect_right(blocks, b + 300) - 1  # 300 blocks = one hour
        if blocks[-1] < b + 300 or liq == 0:
            continue
        pnl = lp_usdc + lp_eth * rows[j][3]
        out.append((b, pnl / liq, vol, liq, pnl))
    return out


venues = {}
vanilla = json.load(open(os.path.join(DATA, f"swap_{meta['tag']}.json")))
venues["v4 0.05%"] = per_liquidity(v4_rows(vanilla, True))
vp = json.load(open(os.path.join(DATA, f"vp_swaps_{HEAD}.json")))
venues["v4 VolatilePair"] = per_liquidity(v4_rows(vp, False))
for name in V3:
    venues[name] = per_liquidity(v3_rows(name))

SCALE = 1e17  # report per 1e17 units of liquidity (about the depth of these pools)
WEEK = 7 * 7200
weekly = defaultdict(dict)
print(f"window: {DAYS} days, blocks {START}..{HEAD}\n")
print(f"{'venue':18s} {'swaps':>9s} {'volume':>15s} {'LP P&L @1h':>13s} {'$ per 1e17 L / week':>20s} {'avg liquidity':>14s}")
for name, rows in venues.items():
    for b, r, vol, liq, pnl in rows:
        w = (b - START) // WEEK
        weekly[w][name] = weekly[w].get(name, 0.0) + r * SCALE
    weeks_active = len({(b - START) // WEEK for b, *_ in rows})
    tot = sum(r for _, r, *_ in rows) * SCALE
    print(f"{name:18s} {len(rows):9,d} {sum(x[2] for x in rows):15,.0f} {sum(x[4] for x in rows):13,.0f} "
          f"{tot / max(1, weeks_active):20,.0f} {sum(x[3] for x in rows) / len(rows):14.2e}")

print("\nweekly $ per 1e17 units of liquidity (higher is better for an LP in range):")
names = list(venues)
print("week  " + "".join(f"{n:>18s}" for n in names) + "   best")
for w in sorted(weekly)[:-1]:  # last week is partial
    row = weekly[w]
    best = max(row, key=row.get)
    print(f"{w:4d}  " + "".join(f"{row.get(n, float('nan')):18,.0f}" for n in names) + f"   {best}")

# Allocator: hold last week's best venue (among venues alive both weeks) vs staying in each venue.
print("\nallocator vs staying put (sum of weekly $ per 1e17 L, weeks where all compared venues traded):")
ws = sorted(weekly)[:-1]
for group in (["v4 0.05%", "v3 0.05%", "v3 0.30%"], names):
    alloc = 0.0
    stay = defaultdict(float)
    counted = 0
    for prev, cur in zip(ws, ws[1:]):
        if not all(n in weekly[prev] and n in weekly[cur] for n in group):
            continue
        pick = max(group, key=lambda n: weekly[prev][n])
        alloc += weekly[cur][pick]
        for n in group:
            stay[n] += weekly[cur][n]
        counted += 1
    hindsight = sum(max(weekly[c][n] for n in group) for p, c in zip(ws, ws[1:]) if all(n in weekly[p] and n in weekly[c] for n in group))
    print(f"  venues {group} over {counted} weeks:")
    print(f"    follow last week's best: {alloc:12,.0f}   perfect hindsight: {hindsight:12,.0f}")
    for n in group:
        print(f"    stay in {n:16s}: {stay[n]:12,.0f}")
