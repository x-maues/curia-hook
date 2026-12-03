"""Share of Ethereum v4 swap flow by pool type: static fee, Labs dynamic hooks, third-party dynamic hooks."""
import json, os, sys, collections
sys.path.insert(0, os.path.expanduser("~/Arbeit/faulo/research"))
from fetch import rpc, logs, POOL_MANAGER, T_INIT, T_SWAP, V4_DEPLOY_BLOCK
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
head = int(rpc("eth_blockNumber", []), 16)
ip = os.path.join(OUT, "eth_v4_inits.json")
if os.path.exists(ip):
    inits = json.load(open(ip))
else:
    raw = logs(POOL_MANAGER, [T_INIT], V4_DEPLOY_BLOCK, head)
    inits = {e["topics"][1]: dict(c0="0x" + e["topics"][2][-40:], c1="0x" + e["topics"][3][-40:], fee=int(e["data"][2:66], 16), hooks="0x" + e["data"][2 + 128 + 24:2 + 192]) for e in raw}
    json.dump(inits, open(ip, "w"))
print("pools initialized:", len(inits), "dynamic:", sum(1 for p in inits.values() if p["fee"] == 0x800000))
sp = os.path.join(OUT, "eth_v4_swaps7d.json")
if os.path.exists(sp):
    sw = json.load(open(sp))
else:
    raw = logs(POOL_MANAGER, [T_SWAP], head - 7 * 7200, head, chunk=2000)
    sw = [[e["topics"][1], e["data"]] for e in raw]
    json.dump(sw, open(sp, "w"))
WETH = "0x0000000000000000000000000000000000000000"
USD = {"0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": 6, "0xdac17f958d2ee523a2206206994597c13d831ec7": 6}
def s(v): return v - (1 << 256) if v >= 1 << 255 else v
cnt = collections.Counter(); vol = collections.Counter(); byhook = collections.Counter(); hookvol = collections.Counter(); hookpools = collections.defaultdict(set)
for pid, d in sw:
    p = inits.get(pid)
    if not p: continue
    a0, a1 = s(int(d[2:66], 16)), s(int(d[66:130], 16))
    usd = None
    if p["c0"] == WETH: usd = abs(a0) / 1e18 * 3000
    elif p["c0"] in USD: usd = abs(a0) / 1e6
    elif p["c1"] in USD: usd = abs(a1) / 1e6
    kind = "static, no hook" if p["fee"] != 0x800000 and p["hooks"] == "0x" + "0" * 40 else ("static fee, hooked" if p["fee"] != 0x800000 else "dynamic fee")
    cnt[kind] += 1
    if usd: vol[kind] += usd
    if kind == "dynamic fee":
        byhook[p["hooks"]] += 1; hookpools[p["hooks"]].add(pid)
        if usd: hookvol[p["hooks"]] += usd
print(f"swaps over 7 days: {len(sw):,}")
for k in cnt: print(f"  {k:20s} swaps {cnt[k]:9,d}  priced volume ${vol[k]:15,.0f}")
print("\ndynamic-fee hooks by priced volume:")
for h, v in hookvol.most_common(25): print(f"  {h}  pools {len(hookpools[h]):4d}  swaps {byhook[h]:8,d}  ${v:15,.0f}")
