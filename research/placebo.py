"""Is the concentration of LP alpha evidence of skill, or would random wallets look the same?

Null hypothesis: wallets are random bundles of positions. Keep every position's result and every wallet's number of
positions, shuffle which positions belong to which wallet, and recompute the headline statistics. If the real numbers
sit inside the shuffled distribution, they say nothing about skill.
"""
import json, os, random
from collections import defaultdict

DATA = os.path.join(os.path.dirname(__file__), "data")
rows = [r for r in json.load(open(os.path.join(DATA, "positions.json"))) if r["capital"] >= 100 and not r["jit"]]


def stats(owners):
    w = defaultdict(float)
    for r, o in zip(rows, owners):
        w[o] += r["alpha"]
    vals = sorted(w.values(), reverse=True)
    k = max(1, len(vals) // 10)
    pos = sum(v for v in vals if v > 0)
    winners = sum(1 for v in vals if v > 0)
    return sum(vals[:k]) / pos, sum(vals[k:]), winners / len(vals)


real = stats([r["owner"] for r in rows])
owners = [r["owner"] for r in rows]
rng = random.Random(11)
sims = []
for _ in range(2_000):
    rng.shuffle(owners)
    sims.append(stats(owners))

for i, name in enumerate(["top-10% share of positive alpha", "rest-of-wallets alpha", "share of wallets beating hold"]):
    xs = sorted(s[i] for s in sims)
    above = sum(1 for x in xs if x >= real[i]) / len(xs)
    print(f"{name:34s} real {real[i]:>12,.3f}   shuffled median {xs[len(xs)//2]:>12,.3f}   "
          f"5-95% [{xs[len(xs)//20]:,.3f}, {xs[-len(xs)//20]:,.3f}]   P(shuffled >= real) = {above:.3f}")
