"""Would pricing toxic flow make LPs better off, once arbitrageurs respond?

Each swap's informational edge is what the taker gained against the pool price 5 minutes later, excluding the fee:
    edge = -(LP P&L at 5m) + fee paid.
Under a policy that charges a swap fee f, an informed swap only happens if its edge exceeds f * volume; otherwise the
arbitrageur skips it (the LP neither loses to it nor earns from it). A swap that happens pays the new fee. Flow the policy
does not reprice is assumed unchanged, and so is retail flow under flat fee rises: both generous to flat fees.

First-order only: a skipped arbitrage leaves the pool mispriced for later swaps, which this ignores.
"""
import bisect, json, os
from lp import LP_FEE_PIPS, decode_swap, lp_flows

DATA = os.path.join(os.path.dirname(__file__), "data")
meta = json.load(open(os.path.join(DATA, "latest.json")))
swaps = json.load(open(os.path.join(DATA, f"swap_{meta['tag']}.json")))


def word(d, i):
    return int(d[2 + 64 * i: 2 + 64 * (i + 1)], 16)


def s(v):
    return v - (1 << 256) if v >= 1 << 255 else v


rows = []
for e in sorted(swaps, key=lambda e: (int(e["blockNumber"], 16), int(e["logIndex"], 16))):
    a0, a1, sqrtp, _, _, fee = decode_swap(e)
    b = int(e["blockNumber"], 16)
    rows.append((b, (b - meta["start"]) * 12, a0, a1, (sqrtp / 2 ** 96) ** 2 * 1e12, fee))
times = [r[1] for r in rows]

block_open, block_close, prev = {}, {}, None
for b, t, a0, a1, p, fee in rows:
    block_open.setdefault(b, prev if prev else p)
    block_close[b] = p
    prev = p
blocks = sorted(block_close)
last_move = {blocks[k]: block_close[blocks[k - 1]] / block_open[blocks[k - 1]] - 1 for k in range(1, len(blocks))}

data = []  # (volume, gross LP pnl at 5m excl. fee, gross at 1h excl. fee, momentum?, displacement in block so far)
for i, (b, t, a0, a1, p, fee) in enumerate(rows):
    if times[-1] < t + 3600:
        break
    vol = abs(a1) / 1e6
    r0, r1 = lp_flows(a0, a1, fee)
    lp0, lp1 = r0 / 1e18, r1 / 1e6
    p5 = rows[bisect.bisect_right(times, t + 300) - 1][4]
    p60 = rows[bisect.bisect_right(times, t + 3600) - 1][4]
    lp_fee = vol * LP_FEE_PIPS / 1e6           # what LPs earned from this swap
    paid = vol * fee / 1e6                     # what the taker paid in total (LP fee + protocol cut)
    g5 = lp1 + lp0 * p5 - lp_fee               # LP P&L excluding the LP fee: the informational loss
    g60 = lp1 + lp0 * p60 - lp_fee
    mv = last_move.get(b, 0.0)
    buys = a0 > 0
    momentum = (mv > 0.0005 and buys) or (mv < -0.0005 and not buys)
    data.append((vol, g5, g60, momentum, paid, paid - lp_fee))


def run(fee_of):
    """LP P&L at 1h and volume kept when the LP fee is fee_of(momentum); the protocol's cut is unchanged."""
    pnl, kept, fees = 0.0, 0.0, 0.0
    for vol, g5, g60, momentum, paid, proto in data:
        lp_fee = fee_of(momentum) * vol
        new_total = lp_fee + proto
        edge = -g5  # what the taker gained against the price 5 minutes on, before fees
        # A swap whose edge cleared the old total fee was informed; it is skipped if the new total now exceeds that
        # edge. A swap whose edge was below the old fee traded anyway (retail): it is kept.
        if paid <= edge < new_total:
            continue
        pnl += g60 + lp_fee
        kept += vol
        fees += lp_fee
    return pnl, kept, fees


total_vol = sum(d[0] for d in data)
actual = sum(d[2] + d[0] * LP_FEE_PIPS / 1e6 for d in data)
print(f"{len(data):,} swaps, ${total_vol:,.0f} volume. Actual LP P&L at 1h (0.05% flat): ${actual:,.0f}\n")
print(f"{'policy':46s} {'LP P&L @1h':>13s} {'vs actual':>12s} {'volume kept':>12s} {'fees':>12s}")
policies = [("flat 0.05% (model check)", lambda m: 0.0005)]
for bps in (10, 15, 30):
    policies.append((f"flat {bps / 100:.2f}% on everything", lambda m, r=bps / 1e4: r))
for prem in (5, 10, 20, 30, 50):
    policies.append((f"0.05% base, +{prem / 100:.2f}% on momentum flow", lambda m, r=prem / 1e4: 0.0005 + (r if m else 0)))
for base, prem in ((3, 20), (3, 30), (1, 30)):
    policies.append((f"{base / 100:.2f}% base, +{prem / 100:.2f}% on momentum flow", lambda m, b=base / 1e4, r=prem / 1e4: b + (r if m else 0)))
for name, fn in policies:
    pnl, kept, fees = run(fn)
    print(f"{name:46s} {pnl:13,.0f} {pnl - actual:+12,.0f} {kept / total_vol:12.1%} {fees:12,.0f}")


# Robustness: the same policies on each half of the year separately, so a result driven by one stretch shows up.
half = len(data) // 2
for label, part in (("first half", data[:half]), ("second half", data[half:])):
    saved = data
    data = part
    base = sum(d[2] + d[0] * LP_FEE_PIPS / 1e6 for d in part)
    print(f"\n{label}: actual LP P&L at 1h ${base:,.0f}")
    for name, fn in policies[4:9]:
        pnl, kept, _ = run(fn)
        print(f"  {name:44s} {pnl:13,.0f} {pnl - base:+12,.0f} {kept / sum(d[0] for d in part):8.1%}")
    data = saved
