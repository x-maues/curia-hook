"""Backtest a PricingHook policy on a year of real Uniswap v4 ETH/USDC swaps.

Every historical swap is repriced with the hook's exact fee function (policy.py), using the pool's tick before the swap
and an Ethereum timestamp. The arbitrage response is the one validated in counterfactual.py: a swap whose 5-minute
edge cleared the fee it actually paid was informed, and it is skipped if the new fee exceeds that edge; anything else
trades. LPs keep the LP fee; the protocol's cut is unchanged. Reported: LP P&L marked one hour on, volume kept, and what
small trades pay, so the cost to ordinary users is visible next to the gain to LPs.

    python3 backtest.py               # sweep, then the best policies on each half of the year
"""
import bisect, itertools, json, os, sys
from lp import LP_FEE_PIPS, decode_swap, lp_flows
from policy import Policy, Pool

DATA = os.path.join(os.path.dirname(__file__), "data")
meta = json.load(open(os.path.join(DATA, "latest.json")))
GENESIS_TS = 1_438_269_973  # block 1's timestamp; 12-second slots since the merge are close enough for half-lives


def load():
    swaps = json.load(open(os.path.join(DATA, f"swap_{meta['tag']}.json")))
    rows = []
    for e in sorted(swaps, key=lambda e: (int(e["blockNumber"], 16), int(e["logIndex"], 16))):
        a0, a1, sqrtp, _, tick, fee = decode_swap(e)
        b = int(e["blockNumber"], 16)
        rows.append((b, a0, a1, (sqrtp / 2 ** 96) ** 2 * 1e12, tick, fee))
    times = [(b - meta["start"]) * 12 for b, *_ in rows]
    start_ts = 1_764_547_200  # ~2025-12-01, the window start; only seconds between swaps matter here
    out = []
    pre_tick = rows[0][4]
    for i, (b, a0, a1, p, tick, fee) in enumerate(rows):
        t = times[i]
        if times[-1] < t + 3600:
            break
        vol = abs(a1) / 1e6
        r0, r1 = lp_flows(a0, a1, fee)
        p5 = rows[bisect.bisect_right(times, t + 300) - 1][3]
        p60 = rows[bisect.bisect_right(times, t + 3600) - 1][3]
        lp_fee = vol * LP_FEE_PIPS / 1e6
        paid = vol * fee / 1e6
        g5 = r1 / 1e6 + r0 / 1e18 * p5 - lp_fee
        g60 = r1 / 1e6 + r0 / 1e18 * p60 - lp_fee
        out.append((start_ts + t, pre_tick, a0 < 0, vol, g5, g60, paid, paid - lp_fee))
        pre_tick = tick
    return out


def run(data, policy: Policy, min_fee=100, max_fee=10_000, competitive=True):
    """competitive=True (model B): uninformed flow charged more than it paid before routes to the cheaper pool.
    competitive=False (model A, upper bound): uninformed flow stays whatever it is charged."""
    pool = Pool(policy, min_fee, max_fee, data[0][1], data[0][0])
    pnl = kept = fees = small_v = small_f = 0.0
    for now, tick, zfo, vol, g5, g60, paid, proto in data:
        f, _ = pool.price_swap(tick, zfo, now)
        lp_fee = vol * f / 1e6
        edge = -g5
        informed = edge >= paid
        if informed and edge < lp_fee + proto:
            continue  # the informed swap no longer pays: it goes elsewhere
        if competitive and not informed and lp_fee + proto > paid * 1.0001:
            continue  # an ordinary swap charged more than the 0.05% pool next door: routed there
        pnl += g60 + lp_fee
        kept += vol
        fees += lp_fee
        if vol < 1_000:
            small_v += vol
            small_f += lp_fee
    return pnl, kept, fees, (1e4 * small_f / small_v if small_v else 0)  # small-trade fee in basis points


if __name__ == "__main__":
    data = load()
    total = sum(d[3] for d in data)
    base = run(data, Policy(baseFee=500))
    print(f"{len(data):,} swaps, ${total:,.0f}. Flat 0.05% through the hook's own code: LP P&L @1h ${base[0]:,.0f}\n")
    results = []
    grid = itertools.product((100, 200, 400, 800), (1_000, 2_000, 3_000, 5_000), (2, 5, 10), (12, 36, 120))
    for mpt, cap, thr, hl in grid:
        pol = Policy(baseFee=500, momentumPerTick=mpt, maxMomentum=cap, thresholdTicks=thr, halfLife=hl)
        pnl, kept, fees, small = run(data, pol)
        results.append((pnl, kept / total, small, mpt, cap, thr, hl))
    results.sort(reverse=True)
    print("Model B (competitive: ordinary flow charged more than before leaves). Best policies:")
    print(f"{'perTick':>8s} {'cap':>6s} {'thr':>4s} {'halfLife':>8s} {'LP P&L @1h':>13s} {'vs flat':>11s} {'vol kept':>9s} {'small-trade fee':>16s} {'model A':>12s}")
    for pnl, kept, small, mpt, cap, thr, hl in results[:8]:
        pol = Policy(baseFee=500, momentumPerTick=mpt, maxMomentum=cap, thresholdTicks=thr, halfLife=hl)
        upper = run(data, pol, competitive=False)[0]
        print(f"{mpt:8d} {cap:6d} {thr:4d} {hl:7d}s {pnl:13,.0f} {pnl - base[0]:+11,.0f} {kept:9.1%} {small:13.2f} bp {upper - base[0]:+12,.0f}")

    print("\nTop 3 under model B, on each half of the year (overfitting check):")
    half = len(data) // 2
    for pnl, kept, small, mpt, cap, thr, hl in results[:3]:
        pol = Policy(baseFee=500, momentumPerTick=mpt, maxMomentum=cap, thresholdTicks=thr, halfLife=hl)
        line = []
        for part in (data[:half], data[half:]):
            b = run(part, Policy(baseFee=500))[0]
            line.append(f"{run(part, pol)[0] - b:+,.0f}")
        print(f"  {mpt}/{cap}/{thr}/{hl}s: first half {line[0]}, second half {line[1]}")
