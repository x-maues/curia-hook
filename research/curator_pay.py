"""Would a curator's performance fee reward honest pricing? (FINDINGS #20, candidate)

A curator is paid a share of the fees charged above the pair's ordinary 0.05%: the premium their policy captured. That
pays for overcharging too, unless the ladder stops it. This replays each policy over the year twice, with the full rails
(no ladder) and under the ladder (4h epochs, -2 bp target, thin epochs a miss), and reports the premium a curator's share
would be cut from, and what LPs keep. Model B throughout: ordinary flow charged more routes to the pool next door.
"""
import numpy as np
from oracle_gap import load, oracle_push, gap_fees
from ladder import ladder, TIERS, MARK_LAG

data, cex = load()
n = len(data)
col = lambda k: np.array([s[k] for s in data])
t, vol, g5, paid, proto, buy, pre = col("t"), col("vol"), col("g5"), col("paid"), col("proto"), col("buy"), col("pre")
push = oracle_push(cex, 0.005)
mark = np.array([push(s["t"] + MARK_LAG) or np.nan for s in data])
now = np.array([push(s["t"]) or np.nan for s in data])
m_ex = col("r1") + col("r0") * np.nan_to_num(mark, nan=pre) - col("lp_fee")
gap = np.nan_to_num(1e4 * (now / pre - 1))

policies = {
    "gap 0.5/1%/40bp": gap_fees(gap, buy, 500, 0.5, 10_000, 40, 0),
    "gap 0.75/1%/25bp": gap_fees(gap, buy, 500, 0.75, 10_000, 25, 0),
    "flat 0.05%": np.full(n, 500.0),
    "flat 0.10%": np.full(n, 1000.0),
    "flat 0.30%": np.full(n, 3000.0),
    "flat 1.00%": np.full(n, 10_000.0),
    "gap, base 0.15%": gap_fees(gap, buy, 1500, 0.5, 9_000, 40, 0),
}
SHARE = 0.2
print(f"{n:,} swaps. Curator paid {SHARE:.0%} of fees above 0.05%. LP result net of the curator's share. Model B.\n")
print(f"{'policy':18s} | {'no ladder: curator':>18s} {'LPs':>12s} | {'ladder: curator':>16s} {'LPs':>12s} {'on rails':>9s}")
for name, f in policies.items():
    e1, e2 = {}, {}
    p1, _, _, _ = ladder(t, vol, m_ex, g5, paid, proto, f, 10**12, 1, -10**9, 0, tiers=[TIERS[2]] * 3, extra=e1)
    p2, _, tiers, _ = ladder(t, vol, m_ex, g5, paid, proto, f, 4 * 3600, 2, -200, 10_000, True, extra=e2)
    c1, c2 = SHARE * e1.get("premium", 0), SHARE * e2.get("premium", 0)
    print(f"{name:18s} | {c1:18,.0f} {p1 - c1:12,.0f} | {c2:16,.0f} {p2 - c2:12,.0f} {tiers[2] / sum(tiers):9.0%}")

print(f"\nAlternative: the curator earns {SHARE:.0%} of the LPs' markout in each epoch where it is positive (a performance fee")
print("on LP profit, not on fees charged). Under the ladder.")
print(f"{'policy':18s} {'curator':>10s} {'LPs net':>12s}")
for name, f in policies.items():
    tr = []
    p, _, tiers, _ = ladder(t, vol, m_ex, g5, paid, proto, f, 4 * 3600, 2, -200, 10_000, True, trace=tr)
    cum = [x[1] for x in tr] + [p]
    per = np.diff(np.array(cum, dtype=float))
    c = SHARE * per[per > 0].sum()
    print(f"{name:18s} {c:10,.0f} {p - c:12,.0f}")
