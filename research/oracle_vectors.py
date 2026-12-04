"""Test vectors pinning OracleGapPolicy.feeFor to oracle_gap.gap_fee, the function the backtest priced swaps with.
Written to test/fixtures/oracle_vectors.json, read by OracleGapParityTest (test/OracleGapPolicy.t.sol).

    python3 oracle_vectors.py
"""
import json, os, random
from oracle_gap import gap_fee

random.seed(18)
PARAMS = [(500, 40, 5_000, 10_000), (3000, 25, 7_500, 7_500), (100, 0, 9_000, 100_000), (0, 5, 1, 50)]  # base, dead, shareBps, cap
cases = []
for base, dead, share_bps, cap in PARAMS:
    gaps, above, zfo, fees = [], [], [], []
    for _ in range(250):
        g = random.choice([0, 1, dead - 1, dead, dead + 1, random.randint(0, 100), random.randint(0, 5_000), random.randint(0, 200_000)])
        g = max(0, g)
        a, z = random.random() < 0.5, random.random() < 0.5
        signed = (g + 0.5) * (1 if a else -1)  # the contract floors |gap|; +0.5 keeps the float on the same whole bp
        gaps.append(g); above.append(a); zfo.append(z)
        fees.append(int(gap_fee(signed, not z, base, share_bps / 10_000, cap, dead)))
    cases.append(dict(params=[base, dead, share_bps, cap], gaps=gaps, marketAbove=above, zeroForOne=zfo, fees=fees))
out = os.path.join(os.path.dirname(__file__), "..", "test", "fixtures", "oracle_vectors.json")
json.dump({"cases": cases}, open(out, "w"))
print(f"{len(cases)} parameter sets, {sum(len(c['fees']) for c in cases)} vectors -> {out}")
