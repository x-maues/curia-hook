"""Where on Uniswap v4 are LPs losing money right now? One day of swaps in Robinhood Chain's 60 most active v4 pools.

Per pool: the LP side's result one hour after each swap (LP flows marked at the pool's own price an hour on), per $10k
of volume and in dollars, in the pool's numeraire (ETH, USDG or SPY; whichever side it has, in that order of
preference). The ratio is unit-free, so pools are comparable. Pools are grouped by kind from their tokens and hook.
"""
import bisect, json, os, sys
from collections import defaultdict
from sessions import call, PM, SWAP

DAY_BLOCKS = 765_000  # ~0.113 s per block
USD = {"ETH": 1676.0, "WETH": 1676.0, "USDG": 1.0, "USDC": 1.0, "SPY": 737.0}
VOLATILE_PAIR = "0x987e330f00b79864a07fe81dfac344d0078abcc0"
STOCKS = {"SPY", "NVDA", "MU", "GOOGL", "QQQ", "TSLA", "AAPL", "AMZN", "META", "MSFT", "INTC", "TTEQ", "HOOD", "COIN", "AMD"}


def logs_for(pool, lo, hi):
    try:
        return call("eth_getLogs", [{"address": PM, "fromBlock": hex(lo), "toBlock": hex(hi), "topics": [SWAP, pool]}])
    except RuntimeError as e:
        if not any(k in str(e) for k in ("exceeds", "spans", "timed out")) or hi - lo < 10:
            raise
        mid = (lo + hi) // 2
        return logs_for(pool, lo, mid) + logs_for(pool, mid + 1, hi)


def kind(p):
    s0, s1, hook = p["sym0"], p["sym1"], p["hooks"].lower()
    if hook == VOLATILE_PAIR:
        return "VolatilePair (Labs)"
    if s0 in STOCKS or s1 in STOCKS:
        return "stock token"
    if {s0, s1} <= {"ETH", "WETH", "USDG", "USDC"}:
        return "major, vanilla" if hook == "0x" + "0" * 40 else "major, other hook"
    return "long tail, no hook" if hook == "0x" + "0" * 40 else "long tail, hooked"


def main():
    pools = json.load(open("pools.json"))
    head = int(call("eth_blockNumber", []), 16)
    cache = f"painmap_{head // 1_000_000}.json"
    data = json.load(open(cache)) if os.path.exists(cache) else {}
    for p in pools:
        if p["pool"] in data:
            continue
        got = []
        lo = head - DAY_BLOCKS
        while lo <= head:
            hi = min(lo + 400_000, head)
            got += logs_for(p["pool"], lo, hi)
            lo = hi + 1
        data[p["pool"]] = [[int(e["blockNumber"], 16), int(e["logIndex"], 16), e["data"]] for e in got]
        json.dump(data, open(cache, "w"))
        print(f"\r{len(data)}/{len(pools)} pools", end="", flush=True)
    print()

    rows = []
    for p in pools:
        num = next((s for s in ("ETH", "WETH", "USDG", "USDC", "SPY") if s in (p["sym0"], p["sym1"])), None)
        if not num or p["dec0"] is None or p["dec1"] is None:
            continue
        num_is_1 = p["sym1"] == num
        swaps = sorted(data.get(p["pool"], []))
        if len(swaps) < 50:
            continue
        ser = []
        for b, li, d in swaps:
            w = lambda i: int(d[2 + 64 * i: 2 + 64 * (i + 1)], 16)
            a0 = w(0) - (1 << 256) if w(0) >= 1 << 255 else w(0)
            a1 = w(1) - (1 << 256) if w(1) >= 1 << 255 else w(1)
            price = (w(2) / 2 ** 96) ** 2 * 10 ** (p["dec0"] - p["dec1"])  # currency1 per currency0, human
            ser.append((b, -a0 / 10 ** p["dec0"], -a1 / 10 ** p["dec1"], price))
        blocks = [s[0] for s in ser]
        horizon = 3600 * 9  # ~1 hour of 0.113 s blocks (approximately 32k blocks)
        pnl = vol = 0.0
        for i, (b, lp0, lp1, price) in enumerate(ser):
            j = bisect.bisect_right(blocks, b + 31_860) - 1
            if blocks[-1] < b + 31_860 or price <= 0:
                break
            later = ser[j][3]
            if later <= 0:
                continue
            if num_is_1:
                pnl += lp1 + lp0 * later
                vol += abs(lp1)
            else:
                pnl += lp0 + lp1 / later
                vol += abs(lp0)
        if vol == 0:
            continue
        rows.append((kind(p), f"{p['sym0']}/{p['sym1']}", p["fee"], len(ser), vol * USD[num], pnl * USD[num], 1e4 * pnl / vol))

    by_kind = defaultdict(lambda: [0, 0.0, 0.0])
    print(f"{'kind':22s} {'pool':24s} {'fee':>8s} {'swaps':>7s} {'volume $':>14s} {'LP P&L @1h $':>14s} {'per $10k':>9s}")
    for r in sorted(rows, key=lambda r: r[5]):
        print(f"{r[0]:22s} {r[1][:24]:24s} {r[2]:>8} {r[3]:7,d} {r[4]:14,.0f} {r[5]:14,.0f} {r[6]:9.1f}")
        g = by_kind[r[0]]; g[0] += 1; g[1] += r[4]; g[2] += r[5]
    print("\nby kind (one day):")
    for k, (n, v, pl) in sorted(by_kind.items(), key=lambda kv: kv[1][2]):
        print(f"  {k:22s} pools {n:3d}   volume ${v:14,.0f}   LP P&L @1h ${pl:12,.0f}   per $10k {1e4 * pl / v:7.1f}")


if __name__ == "__main__":
    main()
