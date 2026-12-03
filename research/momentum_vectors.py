"""Test vectors pinning MomentumPolicy.sol to policy.py, the Python mirror the backtests price swaps with.

Random swap sequences (tick path, direction, time gaps from sub-second to hours) under several parameter sets, priced
with policy.py's own functions using the contract's state rule: the anchor starts at the first swap's tick. Written to
test/fixtures/momentum_vectors.json, read by test/MomentumParity.t.sol.

    python3 momentum_vectors.py
"""
import json, os, random
from policy import Policy, decayed_anchor, fee

random.seed(11)
PARAMS = [
    dict(baseFee=500, momentumPerTick=30, maxMomentum=3000, reversePerTick=0, maxReverse=0, thresholdTicks=5, halfLife=60),
    dict(baseFee=300, momentumPerTick=100, maxMomentum=20000, reversePerTick=-20, maxReverse=200, thresholdTicks=2, halfLife=12),
    dict(baseFee=0, momentumPerTick=5000, maxMomentum=100000, reversePerTick=40, maxReverse=1000, thresholdTicks=0, halfLife=3600),
    dict(baseFee=1000, momentumPerTick=1, maxMomentum=50, reversePerTick=-5, maxReverse=999, thresholdTicks=30, halfLife=1),
]
cases = []
for pi, prm in enumerate(PARAMS):
    pol = Policy(**prm)
    for seq in range(6):
        tick, now = random.randint(-200_000, 200_000), 1_765_000_000 + random.randint(0, 10**6)
        anchor = at = None
        ticks, dirs, times, fees = [], [], [], []
        for _ in range(40):
            tick += random.choice([0, 0, 1, -1, 3, -3, 10, -10, 40, -40, 300, -300])
            now += random.choice([0, 0, 1, 2, 5, 13, 60, 61, 119, 600, 3600, 86400])
            zfo = random.random() < 0.5
            if at is None:
                anchor, at = tick, now
            anchor = decayed_anchor(anchor, at, tick, prm["halfLife"], now)
            at = now
            f = fee(pol, tick - anchor, zfo, now, 0, 10**7)
            ticks.append(tick); dirs.append(zfo); times.append(now); fees.append(f)
        cases.append(dict(params=[prm[k] for k in ("baseFee", "momentumPerTick", "maxMomentum", "reversePerTick", "maxReverse", "thresholdTicks", "halfLife")],
                          ticks=ticks, zeroForOne=dirs, timestamps=times, fees=fees))
out = os.path.join(os.path.dirname(__file__), "..", "test", "fixtures", "momentum_vectors.json")
os.makedirs(os.path.dirname(out), exist_ok=True)
json.dump({"cases": cases}, open(out, "w"))
print(f"{len(cases)} sequences, {sum(len(c['fees']) for c in cases)} swaps -> {out}")
