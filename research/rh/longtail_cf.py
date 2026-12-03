"""Would flow-aware pricing recover creator losses in single-venue launch pools?

The hooked long-tail pools on Robinhood Chain: one launch position each, owned by the creator's wallet, losing ~25% of
volume within an hour. Their LP fee is 0 (the launchpad hook takes its cut separately). Most such tokens trade in one
pool, so ordinary flow has nowhere cheaper to go: the competitive-routing objection that sank surcharge pricing on
ETH/USDC does not apply. Informed flow still only trades if its edge covers the fee (the same response model).

Each swap is repriced with the hook's exact function (research/policy.py), using the pool's pre-swap tick and a
timestamp from the block number (~0.113 s per block).
"""
import bisect, json, os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from policy import Policy, Pool
from painmap import kind

pools = {p["pool"]: p for p in json.load(open("pools.json"))}
data = json.load(open(sorted(f for f in os.listdir(".") if f.startswith("painmap_"))[-1]))
HORIZON = 31_860  # ~1 hour of blocks
EDGE = 2_655  # ~5 minutes


def series(p, swaps):
    num_is_1 = p["sym1"] in ("ETH", "WETH")
    out = []
    pre = None
    for b, li, d in sorted(swaps):
        w = lambda i: int(d[2 + 64 * i: 2 + 64 * (i + 1)], 16)
        a0 = w(0) - (1 << 256) if w(0) >= 1 << 255 else w(0)
        a1 = w(1) - (1 << 256) if w(1) >= 1 << 255 else w(1)
        tick = w(4) - (1 << 256) if w(4) >= 1 << 255 else w(4)
        price = (w(2) / 2 ** 96) ** 2 * 10 ** (p["dec0"] - p["dec1"])
        out.append((b, -a0 / 10 ** p["dec0"], -a1 / 10 ** p["dec1"], price, pre if pre is not None else tick, a0 < 0))
        pre = tick
    return out, num_is_1


def run(ser, num_is_1, policy):
    blocks = [s[0] for s in ser]
    pool = Pool(policy, 0, 100_000, ser[0][4], int(ser[0][0] * 0.113))
    base = new = vol = 0.0
    for i, (b, lp0, lp1, price, tick, zfo) in enumerate(ser):
        if blocks[-1] < b + HORIZON or price <= 0:
            break
        p5 = ser[bisect.bisect_right(blocks, b + EDGE) - 1][3]
        p60 = ser[bisect.bisect_right(blocks, b + HORIZON) - 1][3]
        if p5 <= 0 or p60 <= 0:
            continue
        if num_is_1:
            v = abs(lp1); g5 = lp1 + lp0 * p5; g60 = lp1 + lp0 * p60
        else:
            v = abs(lp0); g5 = lp0 + lp1 / p5; g60 = lp0 + lp1 / p60
        f, _ = pool.price_swap(tick, zfo, int(b * 0.113))
        fee = v * f / 1e6
        base += g60
        vol += v
        if -g5 > 0 and -g5 < fee:  # informed flow whose edge no longer covers the fee: it does not trade
            continue
        new += g60 + fee
    return base, new, vol


ETH_USD = 1676.0
policies = {
    "momentum +0.30%/tick, cap 3%, half-life 60s": Policy(baseFee=0, momentumPerTick=3000, maxMomentum=30_000, thresholdTicks=5, halfLife=60),
    "momentum +0.50%/tick, cap 10%, half-life 120s": Policy(baseFee=0, momentumPerTick=5000, maxMomentum=100_000, thresholdTicks=5, halfLife=120),
    "flat 1% on everything": Policy(baseFee=10_000),
}
totals = {k: [0.0, 0.0, 0.0] for k in policies}
for pid, swaps in data.items():
    p = pools.get(pid)
    if not p or kind(p) != "long tail, hooked" or len(swaps) < 200:
        continue
    ser, num_is_1 = series(p, swaps)
    if not ser:
        continue
    for name, pol in policies.items():
        b, n, v = run(ser, num_is_1, pol)
        t = totals[name]; t[0] += b; t[1] += n; t[2] += v
for name, (b, n, v) in totals.items():
    print(f"{name:48s} creator LP @1h: actual ${b * ETH_USD:13,.0f}  with policy ${n * ETH_USD:13,.0f}  "
          f"recovered ${(n - b) * ETH_USD:+13,.0f} ({(n - b) / -b:.0%} of the loss)")
