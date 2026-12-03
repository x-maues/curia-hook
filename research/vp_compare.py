"""Natural experiment: Uniswap Labs' VolatilePair ETH/USDC pool against the vanilla 0.05% ETH/USDC pool, same pair, same
blocks. VolatilePair prices each swap dynamically (a direction-dependent fee that skews after a price move, plus a
mid-block premium on backruns); the vanilla pool charges 0.05% to everyone. If pricing is the lever, VolatilePair's LPs
should lose far less per dollar of volume.

LP side: VolatilePair has no protocol fee, so LPs receive the whole swap input; the vanilla pool's protocol cut is
removed (lp.py). LP P&L per swap is marked at the pool's own price 5 and 60 minutes later.
"""
import bisect, json, os
from fetch import POOL_MANAGER, T_INIT, T_SWAP, logs, rpc
from lp import decode_swap, lp_flows

DATA = os.path.join(os.path.dirname(__file__), "data")
VP = "0x98316e8405502774a5d0a0761276b5d26505a8195c1905169864008d5e7a3eea"
meta = json.load(open(os.path.join(DATA, "latest.json")))

cache = os.path.join(DATA, f"vp_swaps_{meta['head']}.json")
if os.path.exists(cache):
    vp = json.load(open(cache))
else:
    init = logs(POOL_MANAGER, [T_INIT, VP], 21_688_329, meta["head"])
    start = int(init[0]["blockNumber"], 16)
    print("VolatilePair pool initialized at block", start)
    vp = logs(POOL_MANAGER, [T_SWAP, VP], start, meta["head"])
    json.dump(vp, open(cache, "w"))

vanilla = json.load(open(os.path.join(DATA, f"swap_{meta['tag']}.json")))
first_vp = min(int(e["blockNumber"], 16) for e in vp)
vanilla = [e for e in vanilla if int(e["blockNumber"], 16) >= first_vp]


def study(events, protocol_cut):
    rows = []
    for e in sorted(events, key=lambda e: (int(e["blockNumber"], 16), int(e["logIndex"], 16))):
        a0, a1, sqrtp, _, _, fee = decode_swap(e)
        b = int(e["blockNumber"], 16)
        lp0, lp1 = lp_flows(a0, a1, fee) if protocol_cut else (-a0, -a1)
        rows.append(((b - first_vp) * 12, lp0 / 1e18, lp1 / 1e6, (sqrtp / 2 ** 96) ** 2 * 1e12, abs(a1) / 1e6, fee))
    times = [r[0] for r in rows]
    vol = p5 = p60 = fees = 0.0
    for t, lp0, lp1, p, v, fee in rows:
        if times[-1] < t + 3600:
            break
        j5 = bisect.bisect_right(times, t + 300) - 1
        j60 = bisect.bisect_right(times, t + 3600) - 1
        vol += v
        p5 += lp1 + lp0 * rows[j5][3]
        p60 += lp1 + lp0 * rows[j60][3]
        fees += v * (min(fee, 500) if protocol_cut else fee) / 1e6
    return len(rows), vol, p5, p60, fees


days = (meta["head"] - first_vp) * 12 / 86400
print(f"same window: {days:.0f} days from block {first_vp}\n")
print(f"{'pool':30s} {'swaps':>9s} {'volume':>16s} {'avg fee':>9s} {'LP $/10k @5m':>13s} {'@1h':>8s} {'LP P&L @1h':>13s}")
for name, ev, cut in (("vanilla 0.05% (static)", vanilla, True), ("VolatilePair (dynamic)", vp, False)):
    n, v, p5, p60, f = study(ev, cut)
    print(f"{name:30s} {n:9,d} {v:16,.0f} {1e4 * f / v:8.2f}b {1e4 * p5 / v:13.2f} {1e4 * p60 / v:8.2f} {p60:13,.0f}")
