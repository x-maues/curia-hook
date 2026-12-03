"""Which Uniswap v4 pools on Robinhood Chain trade stock tokens? Rank pools by recent swap count, then read each top
pool's currencies from its Initialize event and each token's symbol/decimals from the token contract itself."""
import json, urllib.request, collections, sys
R = "https://rpc.mainnet.chain.robinhood.com"
PM = "0x8366a39cc670b4001a1121b8f6a443a643e40951"
SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f"
INIT = "0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438"

import time

def call(m, p):
    b = json.dumps({"jsonrpc": "2.0", "id": 1, "method": m, "params": p}).encode()
    for attempt in range(8):
        try:
            r = json.load(urllib.request.urlopen(urllib.request.Request(R, data=b, headers={"Content-Type": "application/json", "User-Agent": "faulo-research"}), timeout=90))
            break
        except urllib.error.HTTPError as e:  # public endpoint rate limit: back off
            if e.code != 429 or attempt == 7: raise
            time.sleep(2 ** attempt)
    time.sleep(0.25)
    if "error" in r: raise RuntimeError(r["error"])
    return r["result"]

def text(addr, sig):
    try:
        out = call("eth_call", [{"to": addr, "data": sig}, "latest"])
        if len(out) >= 194:
            n = int(out[66:130], 16); return bytes.fromhex(out[130:130 + 2 * n]).decode(errors="ignore")
        return bytes.fromhex(out[2:]).rstrip(b"\0").decode(errors="ignore")
    except Exception: return "?"

def dec(addr):
    try: return int(call("eth_call", [{"to": addr, "data": "0x313ce567"}, "latest"]), 16)
    except Exception: return None

def logs(topics, lo, hi):
    """All logs in [lo, hi], halving the window whenever the endpoint's 10,000-result cap is hit."""
    try:
        return call("eth_getLogs", [{"address": PM, "fromBlock": hex(lo), "toBlock": hex(hi), "topics": topics}])
    except RuntimeError as e:
        if "exceeds limit" not in str(e) or hi - lo < 10: raise
        mid = (lo + hi) // 2
        return logs(topics, lo, mid) + logs(topics, mid + 1, hi)

head = int(call("eth_blockNumber", []), 16)
import os
if os.path.exists("counts.json"):
    counts = collections.Counter(json.load(open("counts.json")))
else:
    counts = collections.Counter()
    for lo in range(head - 400_000, head, 8_000):
        for l in logs([SWAP], lo, min(lo + 7_999, head)):
            counts[l["topics"][1]] += 1
    json.dump(counts, open("counts.json", "w"))
top = [p for p, _ in counts.most_common(60)]
# Wide ranges are only allowed with one value per topic position, so one query per pool.
# Scan backwards from the head in 10M-block windows (the endpoint's cap) until each pool's Initialize is found.
inits = []
for p in top:
    hi = head
    while hi > 0:
        lo = max(0, hi - 9_999_999)
        got = call("eth_getLogs", [{"address": PM, "fromBlock": hex(lo), "toBlock": hex(hi), "topics": [INIT, p]}])
        if got:
            inits += got
            break
        hi = lo - 1
meta = {}
for l in inits:
    c0, c1 = "0x" + l["topics"][2][-40:], "0x" + l["topics"][3][-40:]
    d = l["data"][2:]
    meta[l["topics"][1]] = dict(c0=c0, c1=c1, fee=int(d[0:64], 16), spacing=int(d[64:128], 16) if int(d[64:128], 16) < 2**255 else int(d[64:128], 16) - 2**256, hooks="0x" + d[128 + 24:192], initBlock=int(l["blockNumber"], 16))
syms = {}
out = []
for p in top:
    m = meta.get(p)
    if not m: continue
    for a in (m["c0"], m["c1"]):
        if a not in syms: syms[a] = ("ETH", 18) if a == "0x" + "0" * 40 else (text(a, "0x95d89b41"), dec(a))
    out.append(dict(pool=p, swaps=counts[p], sym0=syms[m["c0"]][0], sym1=syms[m["c1"]][0], dec0=syms[m["c0"]][1], dec1=syms[m["c1"]][1], **m))
json.dump(out, open("pools.json", "w"), indent=1)
print(f"sampled {sum(counts.values())} swaps in {len(counts)} pools over 400k blocks (~{400_000*0.113/3600:.0f}h)")
for o in out[:45]:
    print(f"{o['swaps']:6d}  {o['sym0'][:10]:>10s}/{o['sym1'][:10]:<10s} fee {o['fee']:>7}  hook {o['hooks'][:10]}  {o['pool'][:12]}")
