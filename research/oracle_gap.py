"""Finding #18: does pricing the gap to the outside market survive routing competition, where momentum and size
premiums did not (#6, #16, #17)?

The idea. A swap that moves the pool toward the outside price is closing a mispricing that exists only in this pool.
An arbitrageur cannot route that trade to the pool next door: the twin has its own gap, and this one stays until
someone closes it. Ordinary flow, trading when the pool already matches the market, pays the base fee and has no reason
to leave. So a fee that charges a share of the gap, only on gap-closing swaps, should tax arbitrage without shedding
ordinary volume, where momentum and size premiums taxed both.

The policy, per swap, from the gap g = ln(P_outside / P_pool before the swap), in basis points:
    |g| < dead               base
    the swap closes the gap  base + min(share * |g|, cap)     (the arbitrageur keeps (1 - share) of its edge)
    the swap widens it       base - discount

The outside price is Binance spot ETH/USDC (cex.py). Oracles tested, from ideal to realistic:
    fast       the exchange price at the swap's second (a pull oracle updated in the transaction)
    lag60      the price a minute earlier
    push 0.5%  a push feed that updates only when the price has moved 0.5% or an hour has passed (Chainlink ETH/USD's
               mainnet parameters); also 0.25% and 0.1%

The accounting is backtest.py's, unchanged, so results are comparable with #6, #16 and #17: a swap whose 5-minute edge
cleared the fee it paid was informed and is skipped if the new fee exceeds that edge; under model B an ordinary swap
charged more than the 0.05% it paid routes to the pool next door. First order only: a skipped arbitrage leaves the pool
mispriced for later swaps, which this ignores (it drops the whole trade, where a real arbitrageur would trade a
smaller amount, so it understates what the policy keeps).

    python3 blocktimes.py && python3 cex.py    # once
    python3 oracle_gap.py
"""
import bisect, json, math, os, random
from blocktimes import load as load_blocktimes
from cex import load as load_cex
from lp import LP_FEE_PIPS, decode_swap, lp_flows

DATA = os.path.join(os.path.dirname(__file__), "data")
meta = json.load(open(os.path.join(DATA, "latest.json")))


def load():
    block_time = load_blocktimes()
    cex = load_cex()
    swaps = json.load(open(os.path.join(DATA, f"swap_{meta['tag']}.json")))
    rows = []
    for e in sorted(swaps, key=lambda e: (int(e["blockNumber"], 16), int(e["logIndex"], 16))):
        a0, a1, sqrtp, _, _, fee = decode_swap(e)
        b = int(e["blockNumber"], 16)
        rows.append((block_time(b), a0, a1, (sqrtp / 2**96) ** 2 * 1e12, fee))
    times = [r[0] for r in rows]
    out = []
    for i in range(1, len(rows)):
        t, a0, a1, p, fee = rows[i]
        if times[-1] < t + 3600:
            break
        outside = cex(t)
        if outside is None:
            continue
        pre = rows[i - 1][3]  # the pool's price before this swap: where the previous one left it
        vol = abs(a1) / 1e6
        r0, r1 = lp_flows(a0, a1, fee)
        p5 = rows[bisect.bisect_right(times, t + 300) - 1][3]
        p60 = rows[bisect.bisect_right(times, t + 3600) - 1][3]
        c60 = cex(t + 3600)
        lp_fee = vol * LP_FEE_PIPS / 1e6
        paid = vol * fee / 1e6
        g5 = r1 / 1e6 + r0 / 1e18 * p5 - lp_fee
        g60 = r1 / 1e6 + r0 / 1e18 * p60 - lp_fee
        g60c = r1 / 1e6 + r0 / 1e18 * c60 - lp_fee if c60 else g60  # marked at the exchange an hour on
        buy = a0 > 0  # the swapper receives ETH: the pool's price goes up
        out.append(dict(t=t, pre=pre, buy=buy, vol=vol, g5=g5, g60=g60, g60c=g60c, paid=paid, proto=paid - lp_fee,
                        r0=r0 / 1e18, r1=r1 / 1e6, lp_fee=lp_fee))
    return out, cex


# --- oracles ------------------------------------------------------------------------------------------------------
def oracle_fast(cex):
    return lambda t: cex(t)


def oracle_lag(cex, lag):
    return lambda t: cex(t - lag)


def oracle_push(cex, deviation, heartbeat=3600):
    """A push feed: the last reported price, re-reported when the market has moved `deviation` or `heartbeat` passed.
    Built by walking the exchange minute by minute."""
    t0 = 1_764_547_200
    reports_t, reports_p = [], []
    last = None
    for t in range(t0, 1_796_169_600, 60):
        p = cex(t)
        if p is None:
            continue
        if last is None or abs(p / last[1] - 1) >= deviation or t - last[0] >= heartbeat:
            last = (t, p)
            reports_t.append(t)
            reports_p.append(p)

    def at(t):
        i = bisect.bisect_right(reports_t, t) - 1
        return reports_p[i] if i >= 0 else None

    return at


# --- the policy -----------------------------------------------------------------------------------------------------
def gap_bps(outside, pool):
    """Signed gap in basis points of the pool's price, as OraclePrice.gapBps computes it (the contract floors |gap|)."""
    return 1e4 * (outside / pool - 1)


def gap_fee(g, buy, base, share, cap, dead, discount=0):
    """OracleGapPolicy.feeFor, line for line: g in basis points (floored to whole bp), share as a fraction of the gap."""
    gap = math.floor(abs(g))
    if gap < dead:
        return base
    closes = (g > 0 and buy) or (g < 0 and not buy)
    if not closes:
        return max(0, base - discount)
    return base + min(gap * round(share * 10_000) // 100, cap)


def arrays(data):
    """The swaps as numpy columns, so a policy sweep runs in milliseconds."""
    import numpy as np
    cols = {k: np.array([s[k] for s in data], dtype=float) for k in ("vol", "g5", "g60", "g60c", "paid", "proto")}
    cols["buy"] = np.array([s["buy"] for s in data])
    return cols


def run(c, fees, competitive=True, mark="g60", sl=slice(None)):
    """LP P&L, volume kept and LP fees when each swap pays fees[i] pips: backtest.py's rule, vectorised."""
    import numpy as np
    vol, g5, paid, proto = c["vol"][sl], c["g5"][sl], c["paid"][sl], c["proto"][sl]
    lp_fee = vol * np.asarray(fees, dtype=float)[sl] / 1e6
    edge = -g5
    informed = edge >= paid
    keep = ~(informed & (edge < lp_fee + proto))
    if competitive:
        keep &= ~(~informed & (lp_fee + proto > paid * 1.0001))
    return float((c[mark][sl] + lp_fee)[keep].sum()), float(vol[keep].sum()), float(lp_fee[keep].sum())


def gap_fees(g, buy, base, share, cap, dead, discount):
    """gap_fee over arrays."""
    import numpy as np
    gap = np.floor(np.abs(g))
    closes = ((g > 0) & buy) | ((g < 0) & ~buy)
    f = np.where(closes, base + np.minimum(gap * round(share * 10_000) // 100, cap), np.maximum(0, base - discount))
    return np.where(gap < dead, base, f)


def toxicity_by_gap(data, oracle):
    """The −9.28 table, cut by the gap instead of by momentum."""
    groups = {}
    for s in data:
        o = oracle(s["t"])
        if o is None:
            continue
        g = gap_bps(o, s["pre"])
        closes = (g > 0 and s["buy"]) or (g < 0 and not s["buy"])
        k = "within 1 bp of the market" if abs(g) < 1 else ("closes the gap " if closes else "widens the gap ") + (
            "by 1-5 bp" if abs(g) < 5 else "by 5-20 bp" if abs(g) < 20 else "by >20 bp")
        v = groups.setdefault(k, [0.0, 0.0, 0.0, 0])
        v[0] += s["vol"]; v[1] += s["g5"] + s["vol"] * LP_FEE_PIPS / 1e6; v[2] += s["g60"] + s["vol"] * LP_FEE_PIPS / 1e6; v[3] += 1
    total = sum(v[0] for v in groups.values())
    print(f"{'group (fast oracle)':34s} {'swaps':>8s} {'vol share':>9s} {'LP $/10k @5m':>13s} {'@1h':>8s} {'LP P&L @1h':>12s}")
    for k in sorted(groups):
        v = groups[k]
        print(f"{k:34s} {v[3]:8,d} {v[0] / total:9.1%} {1e4 * v[1] / v[0]:13.2f} {1e4 * v[2] / v[0]:8.2f} {v[2]:12,.0f}")


if __name__ == "__main__":
    import numpy as np
    data, cex = load()
    c = arrays(data)
    n = len(data)
    total = c["vol"].sum()
    flat = np.full(n, 500.0)
    baseB, baseA = run(c, flat), run(c, flat, competitive=False)
    print(f"{n:,} swaps, ${total:,.0f}. Flat 0.05%: LP P&L @1h ${baseB[0]:,.0f}\n")

    fast = oracle_fast(cex)
    toxicity_by_gap(data, fast)

    oracles = {"fast": fast, "lag60": oracle_lag(cex, 60), "push 0.1%": oracle_push(cex, 0.001),
               "push 0.25%": oracle_push(cex, 0.0025), "push 0.5%": oracle_push(cex, 0.005)}
    pre = np.array([s["pre"] for s in data])
    gaps = {}
    for name, o in oracles.items():
        out = np.array([o(s["t"]) or np.nan for s in data])
        gaps[name] = np.nan_to_num(1e4 * (out / pre - 1))
    rng = np.random.default_rng(7)
    gaps["placebo"] = rng.permutation(gaps["fast"])  # real gap sizes from other swaps: no information

    half = n // 2
    H = {"first half": slice(0, half), "second half": slice(half, n)}
    # share < 1 only: charging the whole gap makes every arbitrage unprofitable, which this first-order model scores as
    # a gain but which in reality leaves the pool stuck off the market.
    grid = [(a, cap, d, 0) for a in (0.25, 0.5, 0.75, 0.9) for cap in (5_000, 10_000, 30_000) for d in (2, 5, 10, 15, 25, 40, 60)]

    print("\nOut of sample, model B: settings chosen on one half of the year, scored on the other.")
    print(f"{'oracle':11s} {'chosen on':>12s} {'share/cap/dead':>15s} {'other half B':>13s} {'other half A':>13s} {'vol kept':>8s}")
    for name in list(oracles) + ["placebo"]:
        for fit, test in (("first half", "second half"), ("second half", "first half")):
            best = max(grid, key=lambda p: run(c, gap_fees(gaps[name], c["buy"], 500, *p), sl=H[fit])[0])
            f = gap_fees(gaps[name], c["buy"], 500, *best)
            out = run(c, f, sl=H[test])
            b = out[0] - run(c, flat, sl=H[test])[0]
            a = run(c, f, competitive=False, sl=H[test])[0] - run(c, flat, competitive=False, sl=H[test])[0]
            print(f"{name:11s} {fit:>12s} {f'{best[0]}/{best[1]}/{best[2]}':>15s} {b:+13,.0f} {a:+13,.0f} {out[1] / c['vol'][H[test]].sum():8.1%}")

    print("\nWhere the gain comes from, full year, model B. 'Fees recaptured' is the robust part: arbitrage that still traded")
    print("and paid more. 'Arbs dropped' is the model-sensitive part (a real arbitrageur would trade a smaller amount).")
    vol, g5, g60, paid, proto = c["vol"], c["g5"], c["g60"], c["paid"], c["proto"]
    old_lp = vol * 500 / 1e6
    edge = -g5
    informed = edge >= paid
    base_pnl = float((g60 + old_lp).sum())
    for name in ("push 0.5%", "lag60", "fast"):
        print(f"  {name}")
        print(f"  {'share/cap/dead':>15s} {'vs flat':>10s} {'recaptured':>11s} {'arbs dropped':>13s} {'ordinary left':>14s} {'of LP loss':>10s} {'charged':>8s}")
        for share, cap, dead in ((0.5, 10_000, 25), (0.75, 10_000, 25), (0.5, 10_000, 40), (0.75, 10_000, 40)):
            f = gap_fees(gaps[name], c["buy"], 500, share, cap, dead, 0)
            new_lp = vol * f / 1e6
            drop_inf = informed & (edge < new_lp + proto)
            drop_ord = ~informed & (new_lp + proto > paid * 1.0001)
            keep = ~drop_inf & ~drop_ord
            recap = float((new_lp - old_lp)[keep].sum())
            d_inf = float(-(g60 + old_lp)[drop_inf].sum())
            d_ord = float(-(g60 + old_lp)[drop_ord].sum())
            tot = recap + d_inf + d_ord
            print(f"  {f'{share}/{cap}/{dead}':>15s} {tot:+10,.0f} {recap:+11,.0f} {d_inf:+13,.0f} {d_ord:+14,.0f} {tot / -base_pnl:10.1%} {(f > 500).mean():8.1%}")

    print("\nFlat fees under model B, for reference:")
    for f in (300, 1000, 3000):
        print(f"  flat {f / 1e4:.2f}%: {run(c, np.full(n, float(f)))[0] - baseB[0]:+,.0f}")
