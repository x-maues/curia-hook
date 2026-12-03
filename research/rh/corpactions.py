"""Every ERC-8056 multiplier update (dividends, splits) on Robinhood Chain since launch, from the UIMultiplierUpdated
event emitted by stock tokens. Output: corpactions.json."""
import json
from sessions import call
T = "0x2205df4534432b2f60654a3fdb48737ffdaf3e9edb1a498bd985bc026b15b055"
head = int(call("eth_blockNumber", []), 16)
out, hi = [], head
while hi > 0:
    lo = max(0, hi - 9_999_999)
    def get(a, b):
        try:
            return call("eth_getLogs", [{"fromBlock": hex(a), "toBlock": hex(b), "topics": [T]}])
        except RuntimeError as e:
            m = (a + b) // 2
            return get(a, m) + get(m + 1, b)
    out += get(lo, hi)
    hi = lo - 1
rows = []
for e in out:
    d = e["data"][2:]
    rows.append(dict(token=e["address"], block=int(e["blockNumber"], 16), tx=e["transactionHash"],
                     old=int(d[0:64], 16) / 1e18, new=int(d[64:128], 16) / 1e18, effectiveAt=int(d[128:192], 16)))
rows.sort(key=lambda r: r["block"])
json.dump(rows, open("corpactions.json", "w"), indent=1)
print(len(rows), "multiplier updates, head", head)
for r in rows: print(r["token"], r["block"], f"{r['old']:.6f} -> {r['new']:.6f}  x{r['new']/r['old'] if r['old'] else 0:.6f}", r["effectiveAt"])
