"""Fetch every Swap and ModifyLiquidity event of one Uniswap v4 pool, plus the PositionManager mints that tell us
who owns each position. Raw logs only; analysis lives in analyze.py. Cached to data/ so reruns are free."""
import json, os, sys, time, urllib.request

# Tenderly's public gateway accepts wide, filtered getLogs ranges (<= 10k results); MEV Blocker caps ranges at 10k blocks.
RPCS = os.environ.get("RPCS", "https://gateway.tenderly.co/public/mainnet,https://rpc.mevblocker.io").split(",")
POOL_MANAGER = "0x000000000004444c5dc75cB358380D2e3dE08A90"
POSITION_MANAGER = "0xbd216513d74c8cf14cf4747e6aaa6420ff64ee9e"
POOL = os.environ.get("POOL", "0x21c67e77068de97969ba93d4aab21826d33ca12bb9f565d8496e8fda8a82ca27")
T_SWAP = "0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f"
T_MODIFY = "0xf208f4912782fd25c7f114ca3723a2d5dd6f3bcc3ac8db5af63baa85f711d5ec"
T_INIT = "0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438"
T_TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
V4_DEPLOY_BLOCK = 21_688_329
CHUNK = 200_000  # starting range; halved automatically when an endpoint refuses it
DATA = os.path.join(os.path.dirname(__file__), "data")


class RangeTooLarge(Exception):
    pass


def rpc(method, params, tries=5):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    last = None
    for i in range(tries):
        for url in RPCS:
            try:
                req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json", "User-Agent": "faulo-research"})
                res = json.load(urllib.request.urlopen(req, timeout=120))
                if "error" in res:
                    msg = str(res["error"])
                    if "more than" in msg or "exceeds" in msg or "range" in msg.lower():
                        raise RangeTooLarge(msg)
                    raise RuntimeError(msg)
                time.sleep(0.15)
                return res["result"]
            except RangeTooLarge:
                raise
            except Exception as e:  # rate limits, flaky endpoints: try the next one, then back off
                last = e
        time.sleep(2 ** i)
    raise RuntimeError(last)


def logs(address, topics, start, end, chunk=CHUNK):
    """All logs in [start, end], shrinking the range whenever an endpoint refuses it."""
    out, lo = [], start
    while lo <= end:
        hi = min(lo + chunk - 1, end)
        try:
            out += rpc("eth_getLogs", [{"address": address, "fromBlock": hex(lo), "toBlock": hex(hi), "topics": topics}])
            lo = hi + 1
        except RangeTooLarge:
            if chunk <= 50:
                raise
            chunk //= 2
            continue
        print(f"  {len(out)} logs to block {hi}", end="\r", flush=True)
    print()
    return out


def cached(name, fn):
    path = os.path.join(DATA, name)
    if os.path.exists(path):
        return json.load(open(path))
    value = fn()
    json.dump(value, open(path, "w"))
    return value


if __name__ == "__main__":
    days = int(sys.argv[1]) if len(sys.argv) > 1 else 360
    head = int(rpc("eth_blockNumber", []), 16)
    start = head - days * 7_200
    tag = f"{POOL[:10]}_{start}_{head}"

    init = cached(f"init_{POOL[:10]}.json", lambda: logs(POOL_MANAGER, [T_INIT, POOL], V4_DEPLOY_BLOCK, head))
    print("initialize events:", len(init))
    modifies = cached(f"modify_{tag}.json", lambda: logs(POOL_MANAGER, [T_MODIFY, POOL], start, head))
    print("modify events:", len(modifies))
    swaps = cached(f"swap_{tag}.json", lambda: logs(POOL_MANAGER, [T_SWAP, POOL], start, head))
    print("swap events:", len(swaps))

    # Every PositionManager mint in the window (from = 0x0), across all pools: one sweep, then joined to our positions.
    # Positions opened before the window are excluded from the analysis rather than chased back through history.
    owners = cached(f"mints_{tag}.json", lambda: logs(POSITION_MANAGER, [T_TRANSFER, "0x" + "0" * 64], start, head))
    token_ids = {int(m["data"][2 + 64 * 3: 2 + 64 * 4], 16) for m in modifies}
    print("mints in window (all pools):", len(owners), "| positions in pool:", len(token_ids))
    json.dump({"start": start, "head": head, "tag": tag}, open(os.path.join(DATA, "latest.json"), "w"))
