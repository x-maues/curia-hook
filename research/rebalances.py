"""How much do LPs pay to rebalance? (The premise behind a "rebalance by filling incoming flow" hook.)

Using the year of Uniswap v4 ETH/USDC events already fetched by fetch.py: a rebalance is a transaction that both removes
and adds PositionManager liquidity in this pool and swaps in this pool. Its cost here is the swap's fee plus its price
impact (execution price versus the pre-swap mid). Swaps routed to other venues inside the same transaction are invisible
to this method, so the result is a lower bound on rebalancing volume and an exact figure for in-pool rebalancing cost.
"""
import json, os
from collections import defaultdict

DATA = os.path.join(os.path.dirname(__file__), "data")
POSM = "bd216513d74c8cf14cf4747e6aaa6420ff64ee9e"
meta = json.load(open(os.path.join(DATA, "latest.json")))
tag = meta["tag"]


def word(d, i):
    return int(d[2 + 64 * i: 2 + 64 * (i + 1)], 16)


def s(v):
    return v - (1 << 256) if v >= 1 << 255 else v


mods = json.load(open(os.path.join(DATA, f"modify_{tag}.json")))
swaps = json.load(open(os.path.join(DATA, f"swap_{tag}.json")))

tx_adds, tx_removes = defaultdict(int), defaultdict(int)
for m in mods:
    if m["topics"][2][-40:].lower() != POSM:
        continue
    dl = s(word(m["data"], 2))
    if dl > 0:
        tx_adds[m["transactionHash"]] += 1
    elif dl < 0:
        tx_removes[m["transactionHash"]] += 1
rebalance_txs = {t for t in tx_adds if t in tx_removes}

events = sorted(swaps, key=lambda e: (int(e["blockNumber"], 16), int(e["logIndex"], 16)))
prev_price = None
total = dict(n=0, volume=0.0, fees=0.0, impact=0.0)
all_volume = 0.0
for e in events:
    d = e["data"]
    a0, a1 = s(word(d, 0)), s(word(d, 1))
    price = (word(d, 2) / 2 ** 96) ** 2 * 1e12  # USDC per ETH
    vol = abs(a1) / 1e6
    all_volume += vol
    if e["transactionHash"] in rebalance_txs and prev_price:
        fee = vol * word(d, 5) / 1e6
        exec_price = abs(a1) / 1e6 / (abs(a0) / 1e18) if a0 else prev_price
        impact = abs(exec_price - prev_price) / prev_price * vol
        total["n"] += 1; total["volume"] += vol; total["fees"] += fee; total["impact"] += impact
    prev_price = price

days = (meta["head"] - meta["start"]) / 7200
print(f"rebalance transactions (remove + add + swap in this pool): {len(rebalance_txs)} candidate txs, {total['n']} swaps")
print(f"rebalance swap volume: ${total['volume']:,.0f}  of ${all_volume:,.0f} pool volume ({total['volume'] / all_volume:.2%})")
print(f"cost paid: fees ${total['fees']:,.0f} + price impact ${total['impact']:,.0f} = ${total['fees'] + total['impact']:,.0f} over {days:.0f} days")
