"""Can a hook tell toxic flow from benign flow at swap time, using only what it can see on-chain?

Every feature below is available inside beforeSwap: whether this is the block's first swap, whether it continues the
previous block's price move, and its size. For each group: the LP's P&L per $10k of volume, marked at the pool price
5 minutes and 60 minutes later (fees included). If the groups separate sharply, a pricing policy can charge informed
flow for what it takes and charge retail less: a real premise for curated pricing. If not, only an outside oracle helps.
"""
import bisect, json, os
from collections import defaultdict

DATA = os.path.join(os.path.dirname(__file__), "data")
meta = json.load(open(os.path.join(DATA, "latest.json")))
swaps = json.load(open(os.path.join(DATA, f"swap_{meta['tag']}.json")))


def word(d, i):
    return int(d[2 + 64 * i: 2 + 64 * (i + 1)], 16)


def s(v):
    return v - (1 << 256) if v >= 1 << 255 else v


rows = []
for e in sorted(swaps, key=lambda e: (int(e["blockNumber"], 16), int(e["logIndex"], 16))):
    d = e["data"]
    b = int(e["blockNumber"], 16)
    rows.append(dict(b=b, t=(b - meta["start"]) * 12, a0=s(word(d, 0)), a1=s(word(d, 1)),
                     p=(word(d, 2) / 2 ** 96) ** 2 * 1e12, fee=word(d, 5)))
times = [r["t"] for r in rows]

# Price at the end of each block, to know the previous block's move.
block_close, block_open = {}, {}
prev_close = None
for i, r in enumerate(rows):
    if r["b"] not in block_open:
        block_open[r["b"]] = prev_close if prev_close else r["p"]
    block_close[r["b"]] = r["p"]
    prev_close = r["p"]
blocks = sorted(block_close)
prev_block_move = {}
for k in range(1, len(blocks)):
    b, pb = blocks[k], blocks[k - 1]
    prev_block_move[b] = block_close[pb] / block_open[pb] - 1  # the last active block's move

groups = defaultdict(lambda: [0.0, 0.0, 0.0, 0])  # volume, pnl5m, pnl1h, n
seen_block = set()
for i, r in enumerate(rows):
    if times[-1] < r["t"] + 3600:
        break
    first = r["b"] not in seen_block
    seen_block.add(r["b"])
    buys_eth = r["a0"] > 0  # swapper receives ETH: pushes the price up
    mv = prev_block_move.get(r["b"], 0.0)
    momentum = (mv > 0.0005 and buys_eth) or (mv < -0.0005 and not buys_eth)
    against = (mv > 0.0005 and not buys_eth) or (mv < -0.0005 and buys_eth)
    vol = abs(r["a1"]) / 1e6
    size = "small <$1k" if vol < 1e3 else "mid $1k-50k" if vol < 5e4 else "large >$50k"
    lp0, lp1 = -r["a0"] / 1e18, -r["a1"] / 1e6
    j5 = bisect.bisect_right(times, r["t"] + 300) - 1
    j60 = bisect.bisect_right(times, r["t"] + 3600) - 1
    pnl5 = lp1 + lp0 * rows[j5]["p"]
    pnl60 = lp1 + lp0 * rows[j60]["p"]
    keys = ["ALL", "first swap of block" if first else "later in block",
            "continues last block's move" if momentum else "reverses last block's move" if against else "after a quiet block",
            size, f"{'first' if first else 'later'} + {'continues' if momentum else 'reverses' if against else 'quiet'}"]
    for k in keys:
        g = groups[k]; g[0] += vol; g[1] += pnl5; g[2] += pnl60; g[3] += 1

total_v = groups["ALL"][0]
print(f"{'group':42s} {'swaps':>9s} {'vol share':>9s} {'LP $/10k @5m':>13s} {'@1h':>9s} {'LP P&L @1h':>13s}")
order = ["ALL", "first swap of block", "later in block", "continues last block's move", "reverses last block's move",
         "after a quiet block", "small <$1k", "mid $1k-50k", "large >$50k"]
order += sorted(k for k in groups if "+" in k)
for k in order:
    v, p5, p60, n = groups[k]
    print(f"{k:42s} {n:9,d} {v / total_v:9.1%} {1e4 * p5 / v:13.2f} {1e4 * p60 / v:9.2f} {p60:13,.0f}")
