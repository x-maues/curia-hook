import { useEffect, useState } from "react";
import { useAccount, usePublicClient, useReadContracts } from "wagmi";
import { formatUnits, maxUint256, parseUnits } from "viem";
import { erc20Abi, mintableAbi, quoterAbi, swapRouterAbi, wethAbi } from "../lib/abis";
import { ADDR } from "../lib/config";
import { usePoolRef } from "../lib/pool";
import { fmtNum } from "../lib/format";
import { pips } from "../lib/math";
import type { usePool } from "../lib/hooks";
import { useTx } from "../lib/tx";

const MIN_SQRT = 4295128740n;
const MAX_SQRT = 1461446703485210103287273052203988822378723970341n;
const TOKENS = { weth: { symbol: "WETH", decimals: 18 }, usdc: { symbol: "USDC", decimals: 6 } } as const;

/** Debounced quote from Uniswap's v4 Quoter: it simulates the swap through the hook, policy fee included. */
function useQuote(zeroForOne: boolean, amountIn: bigint, refreshKey: unknown) {
  const client = usePublicClient();
  const key = usePoolRef().key;
  const [out, setOut] = useState<bigint | undefined>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setOut(undefined);
    setFailed(false);
    if (amountIn === 0n || !client) return;
    let live = true;
    const t = setTimeout(async () => {
      try {
        const { result } = await client.simulateContract({
          address: ADDR.quoter,
          abi: quoterAbi,
          functionName: "quoteExactInputSingle",
          args: [{ poolKey: key, zeroForOne, exactAmount: amountIn, hookData: "0x" }],
        });
        if (live) setOut(result[0]);
      } catch {
        if (live) setFailed(true);
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [client, zeroForOne, amountIn, refreshKey, key]);
  return { out, failed };
}

export default function TradePanel({ pool }: { pool: ReturnType<typeof usePool> }) {
  const { address } = useAccount();
  const tx = useTx();
  const [buy, setBuy] = useState(true);
  const [amount, setAmount] = useState("5");
  const tIn = buy ? TOKENS.usdc : TOKENS.weth;
  const tOut = buy ? TOKENS.weth : TOKENS.usdc;

  const { data, refetch } = useReadContracts({
    contracts: [
      { address: ADDR.weth, abi: erc20Abi, functionName: "balanceOf", args: [address!] },
      { address: ADDR.usdc, abi: erc20Abi, functionName: "balanceOf", args: [address!] },
      { address: ADDR.weth, abi: erc20Abi, functionName: "allowance", args: [address!, ADDR.swapRouter] },
      { address: ADDR.usdc, abi: erc20Abi, functionName: "allowance", args: [address!, ADDR.swapRouter] },
    ],
    query: { enabled: !!address, refetchInterval: 6_000 },
  });
  const [wethBal, usdcBal, wethAllow, usdcAllow] = (data ?? []).map((d) => d.result as bigint | undefined);
  const balance = buy ? usdcBal : wethBal;
  const allowance = buy ? usdcAllow : wethAllow;

  let raw = 0n;
  try {
    raw = parseUnits(amount || "0", tIn.decimals);
  } catch {
    raw = 0n;
  }
  const { out, failed } = useQuote(!buy, raw, pool.sqrtPriceX96);
  const fee = buy ? pool.buyFee : pool.sellFee;

  // Price impact against the pool's mid price, fee excluded, so the two are shown separately.
  const amountInNum = Number(formatUnits(raw, tIn.decimals));
  const outNum = out !== undefined ? Number(formatUnits(out, tOut.decimals)) : undefined;
  const midOut = pool.price && amountInNum ? (buy ? amountInNum / pool.price : amountInNum * pool.price) : undefined;
  const afterFee = midOut !== undefined && fee !== undefined ? midOut * (1 - fee / 1e6) : undefined;
  const impact = outNum !== undefined && afterFee ? Math.max(0, 1 - outNum / afterFee) : undefined;
  const insufficient = balance !== undefined && raw > balance;

  const swap = async () => {
    const steps = [];
    if ((allowance ?? 0n) < raw) {
      steps.push({
        label: `Approve ${tIn.symbol}`,
        send: () => tx.writeContractAsync({ address: buy ? ADDR.usdc : ADDR.weth, abi: erc20Abi, functionName: "approve", args: [ADDR.swapRouter, maxUint256] }),
      });
    }
    steps.push({
      label: `Swap ${tIn.symbol} for ${tOut.symbol}`,
      send: () =>
        tx.writeContractAsync({
          address: ADDR.swapRouter,
          abi: swapRouterAbi,
          functionName: "swap",
          args: [pool.key, { zeroForOne: !buy, amountSpecified: -raw, sqrtPriceLimitX96: buy ? MAX_SQRT - 1n : MIN_SQRT }, { takeClaims: false, settleUsingBurn: false }, "0x"],
        }),
    });
    await tx.run(steps);
    refetch();
    pool.refetch();
  };

  const faucet = () =>
    tx
      .run([
        { label: "Wrap 0.005 ETH", send: () => tx.writeContractAsync({ address: ADDR.weth, abi: wethAbi, functionName: "deposit", value: parseUnits("0.005", 18) }) },
        { label: "Mint 1,000 USDC", send: () => tx.writeContractAsync({ address: ADDR.usdc, abi: mintableAbi, functionName: "mint", args: [address!, 1_000_000_000n] }) },
      ])
      .then(() => refetch());

  const label = !address ? "Connect wallet" : raw === 0n ? "Enter an amount" : insufficient ? `Insufficient ${tIn.symbol}` : `Swap`;

  return (
    <section className="card">
      <div className="spread" style={{ marginBottom: 14 }}>
        <h2>Swap</h2>
        <span className="hint">Fee set by the active rule</span>
      </div>
      <div className="tabs">
        <button className={buy ? "on" : ""} onClick={() => (setBuy(true), setAmount("5"))}>
          Buy WETH
        </button>
        <button className={!buy ? "on" : ""} onClick={() => (setBuy(false), setAmount("0.002"))}>
          Sell WETH
        </button>
      </div>

      <div className="field">
        <div className="spread">
          <label>You pay</label>
          {balance !== undefined && (
            <button className="linkish" onClick={() => setAmount(formatUnits(balance, tIn.decimals))}>
              Balance {fmtNum(Number(formatUnits(balance, tIn.decimals)), 4)}
            </button>
          )}
        </div>
        <div className="input-row">
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <span className="unit">{tIn.symbol}</span>
        </div>
      </div>
      <div className="field">
        <label>You receive</label>
        <div className="input-row readonly">
          <input readOnly value={outNum !== undefined ? fmtNum(outNum, buy ? 6 : 2) : failed ? "No quote" : raw ? "…" : ""} />
          <span className="unit">{tOut.symbol}</span>
        </div>
      </div>

      <dl className="kv">
        <dt>LP fee</dt>
        <dd>{pips(fee)}</dd>
        <dt>Price impact</dt>
        <dd className={impact !== undefined && impact > 0.02 ? "warn-text" : undefined}>{impact !== undefined ? `${(impact * 100).toFixed(2)}%` : "—"}</dd>
        <dt>Rate</dt>
        <dd>{pool.price ? `1 WETH = ${fmtNum(pool.price, 2)} USDC` : "—"}</dd>
      </dl>

      <button className="btn primary wide" disabled={!address || raw === 0n || insufficient || tx.busy || out === undefined} onClick={swap}>
        {label}
      </button>
      {tx.status && <div className="status good">{tx.status}</div>}
      {tx.error && <div className="status err">{tx.error}</div>}

      <div className="spread" style={{ marginTop: 14 }}>
        <span className="hint">Testnet tokens</span>
        <button className="linkish" disabled={!address || tx.busy} onClick={faucet}>
          Wrap 0.005 ETH and mint 1,000 USDC
        </button>
      </div>
    </section>
  );
}
