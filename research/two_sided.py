"""Model B with the two-sided MomentumPolicy that Curia ships: does discounting reversing flow rescue momentum pricing
once ordinary flow can route to a cheaper pool? backtest.py only swept one-sided surcharges.

    python3 two_sided.py
"""
import itertools, sys
from backtest import load, run
from policy import Policy
d = load()
flat = run(d, Policy(baseFee=500))
flatA = run(d, Policy(baseFee=500), competitive=False)
rows = []
for base, mpt, cap, rev, mrev, thr, hl in itertools.product((500,), (0, 5, 30, 100), (1000, 3000), (0, -2, -10), (50, 200), (5,), (60, 600)):
    if mpt == 0 and cap != 1000: continue
    if rev == 0 and mrev != 50: continue
    p = Policy(baseFee=base, momentumPerTick=mpt, maxMomentum=cap, reversePerTick=rev, maxReverse=mrev, thresholdTicks=thr, halfLife=hl)
    b = run(d, p); a = run(d, p, competitive=False)
    rows.append((b[0] - flat[0], a[0] - flatA[0], b[1] / flat[1], b[3], mpt, cap, rev, mrev, hl))
rows.sort(reverse=True)
print(f"flat 0.05%: LP P&L {flat[0]:,.0f}")
print(f"{'B vs flat':>11} {'A vs flat':>11} {'vol kept':>8} {'small bp':>8}  perTick cap rev maxRev hl")
for r in rows[:8] + [None] + rows[-3:]:
    if r is None: print("..."); continue
    print(f"{r[0]:+11,.0f} {r[1]:+11,.0f} {r[2]:8.1%} {r[3]:8.2f}  {r[4]} {r[5]} {r[6]} {r[7]} {r[8]}")
