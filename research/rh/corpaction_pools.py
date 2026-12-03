"""What happens to Uniswap v4 pools of a Robinhood stock token when its ERC-8056 multiplier changes (dividend, split)?

For each completed corporate action (from Robinhood's own API, corpactions_api.json):
  1. the token's UIMultiplierUpdated events (old, new, effectiveAt), read from the chain;
  2. every v4 pool holding the token (Initialize events with the token as currency0 or currency1);
  3. each pool's swaps from 1 day before to 1 day after effectiveAt: the pool's price per token before and after, and
     the LP side's result on the swaps that traded at the old price after the multiplier changed, marked at the pool's
     price 1 hour after effectiveAt.

    python3 corpaction_pools.py        # writes corpaction_pools.json
"""
import json, os
from sessions import call, PM, SWAP

INIT = "0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438"
UIM = "0x2205df4534432b2f60654a3fdb48737ffdaf3e9edb1a498bd985bc026b15b055"  # UIMultiplierUpdated(uint256,uint256,uint256)
WIN = 9_999_999
HEAD = int(call("eth_blockNumber", []), 16)
SYMS = {}


def pad(a):
    return "0x" + "0" * 24 + a.lower()[2:]


def s256(v):
    return v - (1 << 256) if v >= 1 << 255 else v


def logs(flt, lo, hi):
    try:
        return call("eth_getLogs", [dict(flt, fromBlock=hex(lo), toBlock=hex(hi))])
    except RuntimeError as e:
        if hi - lo < 10:
            raise
        m = (lo + hi) // 2
        return logs(flt, lo, m) + logs(flt, m + 1, hi)


def scan(flt):
    out, hi = [], HEAD
    while hi > 100_000_000 - WIN * 3:  # Robinhood Chain v4 history (stock tokens launched mid-2026)
        lo = max(0, hi - WIN)
        out += logs(flt, lo, hi)
        hi = lo - 1
    return out


_ts = {}


def ts(b):
    if b not in _ts:
        _ts[b] = int(call("eth_getBlockByNumber", [hex(b), False])["timestamp"], 16)
    return _ts[b]


def block_at(t):
    lo, hi = 1, HEAD
    while lo < hi:
        m = (lo + hi) // 2
        if ts(m) < t:
            lo = m + 1
        else:
            hi = m
    return lo


def symbol(a):
    if a not in SYMS:
        if int(a, 16) == 0:
            SYMS[a] = ("ETH", 18)
        else:
            try:
                out = call("eth_call", [{"to": a, "data": "0x95d89b41"}, "latest"])
                n = int(out[66:130], 16)
                s = bytes.fromhex(out[130:130 + 2 * n]).decode(errors="ignore")
            except Exception:
                s = "?"
            try:
                d = int(call("eth_call", [{"to": a, "data": "0x313ce567"}, "latest"]), 16)
            except Exception:
                d = 18
            SYMS[a] = (s, d)
    return SYMS[a]


actions = json.load(open("corpactions_api.json"))["corpActions"]
done = [a for a in actions if a["status"].endswith("COMPLETED")]
cache = "corpaction_pools.json"
result = json.load(open(cache)) if os.path.exists(cache) else {}
for a in done:
    dep = [x["contractAddress"] for x in a["deployments"] if str(x["chainId"]) == "4663"]
    if not dep or a["id"] in result:
        continue
    tok = dep[0].lower()
    ups = [dict(block=int(e["blockNumber"], 16), old=int(e["data"][2:66], 16), new=int(e["data"][66:130], 16),
                eff=int(e["data"][130:194], 16)) for e in scan({"address": tok, "topics": [UIM]})]
    inits = scan({"address": PM, "topics": [INIT, None, pad(tok)]}) + scan({"address": PM, "topics": [INIT, None, None, pad(tok)]})
    pools = []
    for e in inits:
        c0, c1 = "0x" + e["topics"][2][-40:], "0x" + e["topics"][3][-40:]
        d = e["data"][2:]
        pools.append(dict(id=e["topics"][1], c0=c0, c1=c1, fee=int(d[0:64], 16), hooks="0x" + d[128 + 24:192],
                          tokenIs0=c0.lower() == tok))
    rec = dict(symbol=a["tokenSymbol"], type=a["type"].replace("CORPORATE_ACTION_TYPE_", ""), details=a["details"],
               token=tok, updates=ups, pools=[])
    for u in ups:
        if not u["eff"] or u["eff"] > ts(HEAD):
            continue
        b0, b1 = block_at(u["eff"] - 86_400), block_at(u["eff"] + 86_400)
        beff = block_at(u["eff"])
        for p in pools:
            sw = logs({"address": PM, "topics": [SWAP, p["id"]]}, b0, min(b1, HEAD))
            if not sw:
                continue
            s0, d0 = symbol(p["c0"])
            s1, d1 = symbol(p["c1"])
            series = []
            for e in sw:
                d = e["data"][2:]
                a0, a1, sq = s256(int(d[0:64], 16)), s256(int(d[64:128], 16)), int(d[128:192], 16)
                p10 = (sq / 2 ** 96) ** 2 * 10 ** (d0 - d1)  # currency1 per currency0
                price = p10 if p["tokenIs0"] else (1 / p10 if p10 else 0)  # quote per stock token
                tok_lp = -(a0 if p["tokenIs0"] else a1) / 1e18
                quote_lp = -(a1 if p["tokenIs0"] else a0) / 10 ** (d1 if p["tokenIs0"] else d0)
                series.append((int(e["blockNumber"], 16), price, tok_lp, quote_lp))
            rec["pools"].append(dict(pool=p["id"], quote=s1 if p["tokenIs0"] else s0, fee=p["fee"], hooks=p["hooks"],
                                     effBlock=beff, eff=u["eff"], mult=(u["old"], u["new"]), swaps=series))
    result[a["id"]] = rec
    json.dump(result, open(cache, "w"))
    print(f"{rec['symbol']:6s} {rec['type']:14s} updates {len(ups)} pools {len(pools)} with swaps {len(rec['pools'])}", flush=True)
