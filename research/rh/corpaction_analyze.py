"""Per corporate action and pool: the pool's price per token just before and after effectiveAt, how long until it
reflects the change, and the LP side's result (marked at the pool price 1h after effectiveAt) on swaps in the first hour."""
import json, sys
d = json.load(open("corpaction_pools.json"))
HOUR = int(3600 / 0.113)
for aid, r in d.items():
    for p in r["pools"]:
        sw = p["swaps"]
        if len(sw) < 3: continue
        eb = p["effBlock"]
        before = [s for s in sw if s[0] < eb]
        after = [s for s in sw if s[0] >= eb]
        if not before or not after: 
            print(f"{r['symbol']:5s} {r['type']:14s} pool {p['pool'][:10]} {p['quote']:5s} swaps {len(sw):4d} (none on one side)"); continue
        pre = before[-1][1]; post1 = [s for s in after if s[0] <= eb + HOUR]
        mark = (post1[-1] if post1 else after[0])[1]
        jump = p["mult"][1] / p["mult"][0]
        lp = sum(q + t * mark for b, _, t, q in post1)
        vol = sum(abs(q) for b, _, t, q in post1)
        print(f"{r['symbol']:5s} {r['type']:14s} x{jump:.5f} pool {p['pool'][:10]} {p['quote']:5s} fee {p['fee']:>7} swaps {len(before):4d}/{len(after):4d} "
              f"price pre {pre:.6g} first-after {after[0][1]:.6g} +1h {mark:.6g} ({mark/pre-1:+.2%})  1h LP {lp:+.4g} {p['quote']} on vol {vol:.4g}")
