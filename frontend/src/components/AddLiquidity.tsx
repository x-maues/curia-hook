import { useState } from "react";
import { useAccount, useReadContracts } from "wagmi";
import { formatUnits, maxUint160, maxUint256, parseUnits } from "viem";
import { erc20Abi, permit2Abi, positionManagerAbi } from "../lib/abis";
import { ADDR } from "../lib/config";
import { fmtUsd } from "../lib/format";
import type { usePool } from "../lib/hooks";
import { encodeMint, liquidityFor, rangeAround } from "../lib/liquidity";
import { useTx } from "../lib/tx";

/**
 * Add liquidity to this pool through Uniswap's own PositionManager. The position is an NFT in your wallet; Curia never
 * holds it. Range: about ±30% around the current price.
 */
export default function AddLiquidity({ pool }: { pool: ReturnType<typeof usePool> }) {
  const { address } = useAccount();
  const tx = useTx();
  const [amount, setAmount] = useState("0.002");

  const { data, refetch } = useReadContracts({
    contracts: [
      { address: ADDR.weth, abi: erc20Abi, functionName: "balanceOf", args: [address!] },
      { address: ADDR.usdc, abi: erc20Abi, functionName: "balanceOf", args: [address!] },
      { address: ADDR.weth, abi: erc20Abi, functionName: "allowance", args: [address!, ADDR.permit2] },
      { address: ADDR.usdc, abi: erc20Abi, functionName: "allowance", args: [address!, ADDR.permit2] },
      { address: ADDR.permit2, abi: permit2Abi, functionName: "allowance", args: [address!, ADDR.weth, ADDR.positionManager] },
      { address: ADDR.permit2, abi: permit2Abi, functionName: "allowance", args: [address!, ADDR.usdc, ADDR.positionManager] },
    ],
    query: { enabled: !!address, refetchInterval: 8_000 },
  });
  const r = (i: number) => data?.[i]?.result as never;
  const wethBal = r(0) as bigint | undefined;
  const usdcBal = r(1) as bigint | undefined;
  const p2 = (i: number) => (r(i) as readonly [bigint, number, number] | undefined) ?? [0n, 0, 0];

  let amount0 = 0n;
  try {
    amount0 = parseUnits(amount || "0", 18);
  } catch {
    amount0 = 0n;
  }
  const ready = pool.sqrtPriceX96 !== undefined && pool.tick !== undefined && amount0 > 0n;
  const [lower, upper] = ready ? rangeAround(pool.tick!, pool.key.tickSpacing) : [0, 0];
  const { liquidity, amount1 } = ready ? liquidityFor(amount0, pool.sqrtPriceX96!, lower, upper) : { liquidity: 0n, amount1: 0n };
  const max0 = (amount0 * 101n) / 100n + 1n;
  const max1 = (amount1 * 102n) / 100n + 1n;
  const short = (wethBal !== undefined && max0 > wethBal) || (usdcBal !== undefined && max1 > usdcBal);
  const empty = pool.liquidity === 0n;

  const add = async () => {
    const now = Math.floor(Date.now() / 1000);
    const steps = [];
    const tokens = [
      { addr: ADDR.weth, sym: "WETH", allow: r(2) as bigint | undefined, p2: p2(4), need: max0 },
      { addr: ADDR.usdc, sym: "USDC", allow: r(3) as bigint | undefined, p2: p2(5), need: max1 },
    ];
    for (const t of tokens) {
      if ((t.allow ?? 0n) < t.need)
        steps.push({ label: `Allow ${t.sym}`, send: () => tx.writeContractAsync({ address: t.addr, abi: erc20Abi, functionName: "approve", args: [ADDR.permit2, maxUint256] }) });
      if (t.p2[0] < t.need || t.p2[1] < now + 600)
        steps.push({
          label: `Allow Uniswap to use ${t.sym}`,
          send: () => tx.writeContractAsync({ address: ADDR.permit2, abi: permit2Abi, functionName: "approve", args: [t.addr, ADDR.positionManager, maxUint160, now + 30 * 86400] }),
        });
    }
    steps.push({
      label: "Add liquidity",
      send: () =>
        tx.writeContractAsync({
          address: ADDR.positionManager,
          abi: positionManagerAbi,
          functionName: "modifyLiquidities",
          args: [encodeMint(pool.key, lower, upper, liquidity, max0, max1, address!), BigInt(now + 600)],
        }),
    });
    await tx.run(steps);
    refetch();
    pool.refetch();
  };

  const usd = pool.price ? Number(formatUnits(amount0, 18)) * pool.price + Number(formatUnits(amount1, 6)) : undefined;
  return (
    <section className="card">
      <div className="spread">
        <h2>Add liquidity</h2>
        {empty && <span className="pill warn">Pool is empty</span>}
      </div>
      <p className="sub">Earn this pool's fees. Your position stays in your wallet; Curia can't touch it.</p>
      <div className="field">
        <label>WETH to add</label>
        <div className="input-row">
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <span className="unit">WETH</span>
        </div>
      </div>
      <div className="kv-lines">
        <span>Plus USDC</span>
        <span className="num">{ready ? Number(formatUnits(amount1, 6)).toFixed(2) : "—"}</span>
        <span>Total value</span>
        <span className="num">{fmtUsd(usd, 2)}</span>
        <span>Price range</span>
        <span className="num">about ±30%</span>
      </div>
      <button className="btn primary wide" disabled={!address || !ready || short || tx.busy} onClick={add}>
        {!address ? "Connect wallet" : short ? "Not enough WETH or USDC" : "Add liquidity"}
      </button>
      {tx.status && <div className="status good">{tx.status}</div>}
      {tx.error && <div className="status err">{tx.error}</div>}
    </section>
  );
}
