"""Reconstruct every LP position in one Uniswap v4 pool and measure, per position and per wallet, the return beyond
simply holding the deposited tokens ("alpha"). Then test whether wallet skill persists from one half of the window
to the next. Input: the raw logs written by fetch.py.

Method, in full, so it can be audited:
  * A position is a PositionManager NFT (ModifyLiquidity sender == PositionManager, salt == tokenId) minted inside the
    window; its owner is the mint recipient.
  * Token amounts for a liquidity change are the exact concentrated-liquidity formulas at the pool price at that
    moment (the latest swap's sqrtPrice).
  * Fees: every swap's fee (|input| * fee / 1e6) is credited to positions in range at the pre-swap tick, pro rata to
    their share of active liquidity. Active liquidity is the previous swap's reported liquidity, adjusted by every
    add/remove (any sender) that covers the current tick. A swap that crosses ticks is attributed at its starting tick:
    an approximation that is unbiased across positions but noisy for any single large swap.
  * Alpha (USD) is measured against holding the deposited basket, at the moment each slice leaves: removing a fraction f
    of the position's liquidity compares the tokens withdrawn with f of the remaining deposited basket, both at that
    moment's price. Fees are valued when earned. Only positions still open at the end are marked at the final price.
    (Marking every exit at the final price instead would book market timing as LP skill: in this window ETH fell from
    ~$4,000 to ~$1,700, and an early exit into USDC would look like brilliance. An earlier draft did exactly that.)
  * Capital (USD) = deposits valued at the price when each was made. Return = alpha / capital.
  * JIT positions (added and fully removed within one block) are reported separately: a different trade.
"""
import json, math, os, statistics, sys
from collections import defaultdict

DATA = os.path.join(os.path.dirname(__file__), "data")
POSM = "bd216513d74c8cf14cf4747e6aaa6420ff64ee9e"
MIN_CAPITAL_USD = 100.0
DEC0, DEC1 = 18, 6  # ETH / USDC


def word(data, i):
    return int(data[2 + 64 * i: 2 + 64 * (i + 1)], 16)


def signed(v, bits):
    return v - (1 << bits) if v >= 1 << (bits - 1) else v


def amounts(L, s, tl, tu):
    """Raw token amounts held by liquidity L in [tl, tu) at sqrt price s (not X96)."""
    sa, sb = 1.0001 ** (tl / 2), 1.0001 ** (tu / 2)
    if s <= sa:
        return L * (1 / sa - 1 / sb), 0.0
    if s < sb:
        return L * (1 / s - 1 / sb), L * (s - sa)
    return 0.0, L * (sb - sa)


def usd(a0, a1, s):
    """Value in USD of raw amounts at sqrt price s, where price = USDC raw per ETH raw = s**2."""
    return (a0 * s * s + a1) / 10 ** DEC1


def main():
    meta = json.load(open(os.path.join(DATA, "latest.json")))
    tag = meta["tag"]
    modifies = json.load(open(os.path.join(DATA, f"modify_{tag}.json")))
    swaps = json.load(open(os.path.join(DATA, f"swap_{tag}.json")))
    mints = json.load(open(os.path.join(DATA, f"mints_{tag}.json")))
    init = json.load(open(os.path.join(DATA, f"init_{tag[:10]}.json")))
    fee_pips, spacing = word(init[0]["data"], 0), signed(word(init[0]["data"], 1), 256)
    print(f"pool fee {fee_pips} pips, tick spacing {spacing}, currency0 {init[0]['topics'][2][-40:]}, currency1 {init[0]['topics'][3][-40:]}")

    owner_of = {int(m["topics"][3], 16): "0x" + m["topics"][2][-40:] for m in mints}

    events = [(int(e["blockNumber"], 16), int(e["logIndex"], 16), "S", e) for e in swaps]
    events += [(int(e["blockNumber"], 16), int(e["logIndex"], 16), "M", e) for e in modifies]
    events.sort(key=lambda x: (x[0], x[1]))
    first_swap = next(e for e in events if e[2] == "S")[3]
    s = word(first_swap["data"], 2) / 2 ** 96
    tick = signed(word(first_swap["data"], 4), 256)
    active = word(first_swap["data"], 3)

    pos = {}  # tokenId -> state
    total_fees_usd = 0.0
    for block, _, kind, e in events:
        d = e["data"]
        if kind == "M":
            tl, tu = signed(word(d, 0), 256), signed(word(d, 1), 256)
            dl = signed(word(d, 2), 256)
            if tl <= tick < tu:
                active += dl
            if e["topics"][2][-40:].lower() != POSM:
                continue
            tid = word(d, 3)
            if tid not in owner_of:
                continue  # opened before the window
            p = pos.setdefault(tid, dict(tl=tl, tu=tu, L=0, b0=0.0, b1=0.0, fees=0.0, exit_alpha=0.0,
                                         capital=0.0, first=block, last=block, owner=owner_of[tid], blocks=set()))
            a0, a1 = amounts(abs(dl), s, tl, tu)
            if dl > 0:
                p["b0"] += a0; p["b1"] += a1; p["capital"] += usd(a0, a1, s)
            elif dl < 0 and p["L"] > 0:
                f = min(1.0, -dl / p["L"])
                held0, held1 = f * p["b0"], f * p["b1"]
                p["exit_alpha"] += usd(a0, a1, s) - usd(held0, held1, s)
                p["b0"] -= held0; p["b1"] -= held1
            p["L"] += dl
            p["last"] = block
            p["blocks"].add(block)
        else:
            a0, a1 = signed(word(d, 0), 256), signed(word(d, 1), 256)
            fee = word(d, 5)
            if active > 0:
                f_in0 = -a0 * fee / 1e6 if a0 < 0 else 0.0
                f_in1 = -a1 * fee / 1e6 if a1 < 0 else 0.0
                total_fees_usd += usd(f_in0, f_in1, s)
                for p in pos.values():
                    if p["L"] > 0 and p["tl"] <= tick < p["tu"]:
                        share = min(1.0, p["L"] / active)
                        p["fees"] += usd(f_in0 * share, f_in1 * share, s)
            s = word(d, 2) / 2 ** 96
            active = word(d, 3)
            tick = signed(word(d, 4), 256)

    end_price = s * s * 10 ** DEC0 / 10 ** DEC1
    rows = []
    for tid, p in pos.items():
        open_alpha = 0.0
        if p["L"] > 0:
            rem0, rem1 = amounts(p["L"], s, p["tl"], p["tu"])
            open_alpha = usd(rem0, rem1, s) - usd(p["b0"], p["b1"], s)
        il = p["exit_alpha"] + open_alpha
        jit = len(p["blocks"]) == 1 and p["L"] == 0
        rows.append(dict(tid=tid, owner=p["owner"], capital=p["capital"], alpha=il + p["fees"], fees=p["fees"], il=il,
                         first=p["first"], last=p["last"], open=p["L"] > 0, jit=jit))

    json.dump([{k: r[k] for k in ("tid", "owner", "capital", "alpha", "fees", "first", "jit")} for r in rows],
              open(os.path.join(DATA, "positions.json"), "w"))
    report(rows, meta, end_price, total_fees_usd)


def report(rows, meta, end_price, total_fees_usd):
    out = {}
    real = [r for r in rows if r["capital"] >= MIN_CAPITAL_USD]
    jit = [r for r in real if r["jit"]]
    lps = [r for r in real if not r["jit"]]
    days = (meta["head"] - meta["start"]) / 7200
    print(f"\nwindow: {days:.0f} days, blocks {meta['start']}..{meta['head']}, ETH at end ${end_price:,.0f}")
    print(f"positions opened in window: {len(rows)}  (>= ${MIN_CAPITAL_USD:.0f}: {len(real)}; JIT: {len(jit)}; regular: {len(lps)})")
    print(f"pool LP fees in window: ${total_fees_usd:,.0f}")

    neg = sum(1 for r in lps if r["alpha"] < 0)
    tot_alpha = sum(r["alpha"] for r in lps)
    tot_fees = sum(r["fees"] for r in lps)
    tot_cap = sum(r["capital"] for r in lps)
    print(f"\nREGULAR POSITIONS")
    print(f"  lost to holding: {neg}/{len(lps)} = {neg / len(lps):.1%}")
    tot_il = sum(r["il"] for r in lps)
    print(f"  fees earned ${tot_fees:,.0f} + loss vs holding ${tot_il:,.0f} = alpha ${tot_alpha:,.0f}  (on ${tot_cap:,.0f} deposited)")
    rets = sorted(r["alpha"] / r["capital"] for r in lps)
    print(f"  return vs holding: median {statistics.median(rets):+.2%}, p10 {rets[len(rets) // 10]:+.2%}, p90 {rets[9 * len(rets) // 10]:+.2%}")
    if jit:
        print(f"JIT POSITIONS: {len(jit)}, alpha ${sum(r['alpha'] for r in jit):,.0f}, lost to holding {sum(1 for r in jit if r['alpha'] < 0)}")

    # Wallet level
    w = defaultdict(lambda: dict(alpha=0.0, capital=0.0, n=0))
    for r in lps:
        w[r["owner"]]["alpha"] += r["alpha"]; w[r["owner"]]["capital"] += r["capital"]; w[r["owner"]]["n"] += 1
    wallets = sorted(w.items(), key=lambda x: -x[1]["alpha"])
    winners = [x for x in wallets if x[1]["alpha"] > 0]
    pos_alpha = sum(x[1]["alpha"] for x in winners)
    k = max(1, len(wallets) // 10)
    print(f"\nWALLETS: {len(wallets)}; beat holding: {len(winners)} ({len(winners) / len(wallets):.1%})")
    print(f"  top 10% of wallets ({k}) earned ${sum(x[1]['alpha'] for x in wallets[:k]):,.0f} of ${pos_alpha:,.0f} total positive alpha")
    print(f"  the rest of the wallets combined: ${sum(x[1]['alpha'] for x in wallets[k:]):,.0f}")

    # Persistence: split positions by entry block
    mid = (meta["start"] + meta["head"]) // 2
    h = [defaultdict(lambda: [0.0, 0.0]), defaultdict(lambda: [0.0, 0.0])]
    for r in lps:
        g = h[0] if r["first"] < mid else h[1]
        g[r["owner"]][0] += r["alpha"]; g[r["owner"]][1] += r["capital"]
    both = [o for o in h[0] if o in h[1]]
    print(f"\nPERSISTENCE: wallets active in both halves: {len(both)}")
    if len(both) >= 8:
        a = [h[0][o][0] / h[0][o][1] for o in both]
        b = [h[1][o][0] / h[1][o][1] for o in both]
        rho = spearman(a, b)
        order = sorted(range(len(both)), key=lambda i: -a[i])
        q = max(1, len(both) // 4)
        top, bottom = order[:q], order[-q:]
        def cap_weighted(ix):
            return sum(h[1][both[i]][0] for i in ix) / sum(h[1][both[i]][1] for i in ix)
        print(f"  Spearman rank correlation, first-half vs second-half return: {rho:+.2f}")
        print(f"  first-half top quartile -> second-half return {cap_weighted(top):+.2%}")
        print(f"  first-half bottom quartile -> second-half return {cap_weighted(bottom):+.2%}")
        print(f"  top quartile still beating holding in second half: {sum(1 for i in top if b[i] > 0)}/{len(top)}")
        out["persistence"] = dict(n=len(both), rho=rho, top=cap_weighted(top), bottom=cap_weighted(bottom))

    # Persistence, within each wallet's own history: wallets with >= 4 positions, split chronologically in two.
    by_owner = defaultdict(list)
    for r in lps:
        by_owner[r["owner"]].append(r)
    early, late = [], []
    for o, rs in by_owner.items():
        if len(rs) < 4:
            continue
        rs.sort(key=lambda r: r["first"])
        h1, h2 = rs[: len(rs) // 2], rs[len(rs) // 2:]
        early.append(sum(r["alpha"] for r in h1) / sum(r["capital"] for r in h1))
        late.append(sum(r["alpha"] for r in h2) / sum(r["capital"] for r in h2))
    if len(early) >= 10:
        import random
        rho = spearman(early, late)
        rng = random.Random(7)
        shuffled, hits = late[:], 0
        for _ in range(10_000):
            rng.shuffle(shuffled)
            if spearman(early, shuffled) >= rho:
                hits += 1
        order = sorted(range(len(early)), key=lambda i: -early[i])
        q = max(1, len(early) // 4)
        top_late = [late[i] for i in order[:q]]
        bot_late = [late[i] for i in order[-q:]]
        print(f"\nPERSISTENCE WITHIN WALLETS (>= 4 positions): {len(early)} wallets")
        print(f"  Spearman, earlier-half vs later-half return: {rho:+.2f}   permutation p = {hits / 10_000:.4f}")
        print(f"  earlier top quartile    -> later median {statistics.median(top_late):+.3%}, beat holding {sum(1 for x in top_late if x > 0)}/{q}")
        print(f"  earlier bottom quartile -> later median {statistics.median(bot_late):+.3%}, beat holding {sum(1 for x in bot_late if x > 0)}/{q}")
        out["within"] = dict(n=len(early), rho=rho, p=hits / 10_000, top_late_median=statistics.median(top_late),
                             bottom_late_median=statistics.median(bot_late),
                             top_beat=sum(1 for x in top_late if x > 0), bottom_beat=sum(1 for x in bot_late if x > 0), q=q)

    out.update(dict(days=days, positions=len(lps), lost=neg, wallets=len(wallets), winners=len(winners),
                    top10_alpha=sum(x[1]["alpha"] for x in wallets[:k]), total_pos_alpha=pos_alpha,
                    rest_alpha=sum(x[1]["alpha"] for x in wallets[k:]), median_return=statistics.median(rets),
                    leaders=[dict(owner=o, **v) for o, v in wallets[:15]]))
    json.dump(out, open(os.path.join(DATA, "report.json"), "w"), indent=2)


def spearman(a, b):
    def ranks(x):
        order = sorted(range(len(x)), key=lambda i: x[i])
        r = [0] * len(x)
        for rank, i in enumerate(order):
            r[i] = rank
        return r
    ra, rb = ranks(a), ranks(b)
    n = len(a)
    ma, mb = sum(ra) / n, sum(rb) / n
    cov = sum((x - ma) * (y - mb) for x, y in zip(ra, rb))
    return cov / math.sqrt(sum((x - ma) ** 2 for x in ra) * sum((y - mb) ** 2 for y in rb))


if __name__ == "__main__":
    main()
