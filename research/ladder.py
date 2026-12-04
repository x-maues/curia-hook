"""Finding #19: does earned authority promote the policies that help LPs, on a year of real flow?

CuriaHook's ladder, replayed swap by swap on the year of v4 ETH/USDC behind #18:
  - the curator starts on probation; the fee every swap pays is the policy's, clipped to the current tier's range;
  - each epoch, the LPs' markout (their flows valued at the push oracle `MARK_LAG` seconds after the swap, LP fee
    included) is compared with `target_ppm` x volume;
  - `promote_after` on-target epochs in a row move the curator up a tier; one miss moves them down;
  - an epoch with less than `min_volume` of flow is unscored (or, with `thin_is_miss`, a miss above probation).
Flow responds to the clipped fee with #18's model B: an arbitrage whose edge no longer clears the fee is dropped, and
ordinary flow charged more than the 0.05% it paid routes to the pool next door.

The hook attributes a bucket to the epoch in which it is marked, about two windows after the trade; this attributes
each swap to the epoch it traded in. The difference is a shift of a few minutes at epoch edges.

    python3 ladder.py
"""
import numpy as np
from oracle_gap import load, oracle_push, gap_fees

MARK_LAG = 600  # 5-minute window: a bucket is marked about two windows after its trades

# A mainnet-shaped ladder for a 0.05% pair. Probation lets the gap policy charge at most +0.10%; the rails, +1%.
TIERS = [(500, 1500), (300, 5000), (100, 10_500)]


def ladder(t, vol, m_ex, g5, paid, proto, f_raw, epoch, promote_after, target_ppm, min_volume, thin_is_miss=False, tiers=TIERS, trace=None, extra=None):
    """Replays the ladder. Returns LP P&L, volume kept, epochs per tier, outcome counts."""
    idx = ((t - t[0]) // epoch).astype(np.int64)
    bounds = np.searchsorted(idx, np.arange(idx[-1] + 2))
    tier, streak = 0, 0
    pnl = kept_vol = 0.0
    in_tier = [0, 0, 0]
    outcomes = {"on": 0, "miss": 0, "unscored": 0}
    for e in range(idx[-1] + 1):
        a, b = bounds[e], bounds[e + 1]
        in_tier[tier] += 1
        if trace is not None:
            trace.append((tier, round(pnl)))
        if a == b:
            outcomes["unscored"] += 1
            continue
        lo, hi = tiers[tier]
        f = np.clip(f_raw[a:b], lo, hi)
        lp_fee = vol[a:b] * f / 1e6
        edge = -g5[a:b]
        informed = edge >= paid[a:b]
        keep = ~(informed & (edge < lp_fee + proto[a:b])) & ~(~informed & (lp_fee + proto[a:b] > paid[a:b] * 1.0001))
        mk = float((m_ex[a:b] + lp_fee)[keep].sum())
        v = float(vol[a:b][keep].sum())
        pnl += mk
        if extra is not None:  # fees charged above the pair's 0.05%: what a curator's performance fee would be cut from
            extra['premium'] = extra.get('premium', 0.0) + float((vol[a:b] * np.maximum(f - 500, 0) / 1e6)[keep].sum())
        kept_vol += v
        if v < min_volume:
            if thin_is_miss and tier > 0:
                outcomes["miss"] += 1
                tier, streak = tier - 1, 0
            else:
                outcomes["unscored"] += 1
            continue
        if mk * 1e6 >= target_ppm * v:
            outcomes["on"] += 1
            streak += 1
            if streak >= promote_after and tier < 2:
                tier, streak = tier + 1, 0
        else:
            outcomes["miss"] += 1
            streak = 0
            tier = max(0, tier - 1)
    return pnl, kept_vol, in_tier, outcomes


if __name__ == "__main__":
    data, cex = load()
    n = len(data)
    t = np.array([s["t"] for s in data])
    vol = np.array([s["vol"] for s in data])
    g5 = np.array([s["g5"] for s in data])
    paid = np.array([s["paid"] for s in data])
    proto = np.array([s["proto"] for s in data])
    buy = np.array([s["buy"] for s in data])
    pre = np.array([s["pre"] for s in data])
    push = oracle_push(cex, 0.005)
    mark = np.array([push(s["t"] + MARK_LAG) or np.nan for s in data])
    now = np.array([push(s["t"]) or np.nan for s in data])
    m_ex = np.array([s["r1"] for s in data]) + np.array([s["r0"] for s in data]) * np.nan_to_num(mark, nan=pre) - np.array([s["lp_fee"] for s in data])
    gap = np.nan_to_num(1e4 * (now / pre - 1))

    policies = {
        "flat 0.01%": np.full(n, 100.0),
        "flat 0.05%": np.full(n, 500.0),
        "flat 0.30%": np.full(n, 3000.0),
        "gap 0.5/1%/40bp": gap_fees(gap, buy, 500, 0.5, 10_000, 40, 0),
    }

    def free(f):  # the policy with the whole rails from the start: what the ladder is supposed to rank
        return ladder(t, vol, m_ex, g5, paid, proto, f, 10**12, 1, -10**9, 0, tiers=[TIERS[2]] * 3)

    print(f"{n:,} swaps, ${vol.sum():,.0f}. Ladder tiers (pips): {TIERS}\n")
    print("Each policy with the full rails, no ladder (model B, LP P&L marked at the push oracle after 10 min):")
    for name, f in policies.items():
        p, v, _, _ = free(f)
        print(f"  {name:16s} ${p:+12,.0f}  on ${v:,.0f}  ({p / v * 1e4:+.2f} per $10k)")

    print("\nThe ladder: share of epochs at each tier (probation / established / rails), and LP P&L under it.")
    for epoch in (3600, 4 * 3600, 86400):
        for target in (0, -200, -500):
            for thin in (False, True):
                print(f"\n  epoch {epoch // 3600:>2}h  target {target / 100:+.0f} bp of volume  promote after 2  min $10k  thin epochs {'miss' if thin else 'unscored'}")
                for name, f in policies.items():
                    p, v, tiers, o = ladder(t, vol, m_ex, g5, paid, proto, f, epoch, 2, target, 10_000, thin)
                    tot = sum(tiers)
                    print(f"    {name:16s} {tiers[0] / tot:6.1%} {tiers[1] / tot:6.1%} {tiers[2] / tot:6.1%}   on {o['on']:5d} miss {o['miss']:5d} unscored {o['unscored']:5d}   LP ${p:+11,.0f}")

    # The year, epoch by epoch, for the app's replay chart: 4h epochs, target -2 bp of volume, thin epochs a miss.
    import json, os
    out = {"source": "research/ladder.py (FINDINGS #19)", "epochSeconds": 4 * 3600, "start": int(t[0]), "targetBps": -2,
           "tiers": [[lo, hi] for lo, hi in TIERS], "policies": {}}
    for name, f in policies.items():
        tr = []
        p, v, tiers, o = ladder(t, vol, m_ex, g5, paid, proto, f, 4 * 3600, 2, -200, 10_000, True, trace=tr)
        out["policies"][name] = {"tier": [x[0] for x in tr], "pnl": [x[1] for x in tr], "final": round(p), "free": round(free(f)[0]),
                                 "share": [round(x / sum(tiers), 4) for x in tiers]}
    dst = os.path.join(os.path.dirname(__file__), "..", "frontend", "src", "lib", "ladderReplay.json")
    json.dump(out, open(dst, "w"), separators=(",", ":"))
    print(f"\nwrote {dst}")

