"""Size premium under competition: trades over $50k are 0.3% of swaps and 53% of LP losses (FINDINGS #5), and a policy
can see a swap's size. Does charging large trades more survive model B, where momentum pricing did not (#16)?

    python3 size_premium.py
"""
import sys
from backtest import load
from policy import Policy, Pool
d = load()
def run(d, base, size_usd, size_prem, mom=None, competitive=True):
    pool = Pool(mom, 100, 10_000, d[0][1], d[0][0]) if mom else None
    pnl = kept = 0.0
    for now, tick, zfo, vol, g5, g60, paid, proto in d:
        f = base
        if pool: f, _ = pool.price_swap(tick, zfo, now)
        if vol >= size_usd: f = min(10_000, f + size_prem)
        lp_fee = vol * f / 1e6
        edge = -g5
        informed = edge >= paid
        if informed and edge < lp_fee + proto: continue
        if competitive and not informed and lp_fee + proto > paid * 1.0001: continue
        pnl += g60 + lp_fee; kept += vol
    return pnl, kept
flat = run(d, 500, 1e18, 0)
half = len(d)//2
print(f"flat LP P&L {flat[0]:,.0f}")
res = []
for s in (5_000, 20_000, 50_000, 100_000, 250_000):
    for prem in (100, 300, 1000, 3000):
        b = run(d, 500, s, prem); a = run(d, 500, s, prem, competitive=False)
        h1 = run(d[:half], 500, s, prem)[0] - run(d[:half], 500, 1e18, 0)[0]
        h2 = run(d[half:], 500, s, prem)[0] - run(d[half:], 500, 1e18, 0)[0]
        res.append((b[0]-flat[0], a[0]-flat[0], b[1]/flat[1], h1, h2, s, prem))
res.sort(reverse=True)
print(f"{'B vs flat':>10} {'A vs flat':>10} {'vol kept':>8} {'half1':>9} {'half2':>9}  size$  prem")
for r in res[:10]: print(f"{r[0]:+10,.0f} {r[1]:+10,.0f} {r[2]:8.1%} {r[3]:+9,.0f} {r[4]:+9,.0f}  {r[5]:>6} {r[6]}")
