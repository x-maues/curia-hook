// End-to-end check of the app's own create -> add liquidity -> swap encoding, against a LOCAL fork (anvil on :8547).
// Nothing here touches the real network. Run: anvil --fork-url https://sepolia.unichain.org --port 8547, then
//   npx tsx scripts/e2e-create.ts
import { createPublicClient, createWalletClient, http, maxUint160, maxUint256, parseUnits, type Address } from "viem";
import { unichainSepolia } from "viem/chains";
import { curiaCreateAbi, erc20Abi, feedAbi, permit2Abi, positionManagerAbi, stateViewAbi, swapRouterAbi } from "../src/lib/abis";
import { ADDR } from "../src/lib/config";
import { DEMO_POOL, refFor } from "../src/lib/pool";
import { encodeMint, liquidityFor, rangeAround } from "../src/lib/liquidity";

const RPC = "http://127.0.0.1:8547";
const chain = { ...unichainSepolia, rpcUrls: { default: { http: [RPC] } } };
const pub = createPublicClient({ chain, transport: http(RPC) });
const me: Address = "0x595f16d82A4E2EaA5369e2e9Afdad47a3dEA0eE0"; // the demo trader, impersonated on the fork only
const wallet = createWalletClient({ chain, transport: http(RPC), account: me });

async function send(label: string, req: Parameters<typeof wallet.writeContract>[0]) {
  const hash = await wallet.writeContract(req);
  const r = await pub.waitForTransactionReceipt({ hash });
  console.log(`${r.status === "success" ? "PASS" : "FAIL"}  ${label}  (gas ${r.gasUsed})`);
  if (r.status !== "success") process.exit(1);
}

await pub.request({ method: "anvil_impersonateAccount" as never, params: [me] as never });
await pub.request({ method: "anvil_setBalance" as never, params: [me, "0x8AC7230489E80000"] as never });

// 1. Create, exactly as Create.tsx does
const candidates = Array.from({ length: 60 }, (_, i) => i + 2).filter((s) => s !== DEMO_POOL.spacing);
const slots = await pub.multicall({ contracts: candidates.map((s) => ({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [refFor(s).id] }) as const) });
const free = candidates.find((_, i) => (slots[i].result as readonly [bigint] | undefined)?.[0] === 0n)!;
const ref = refFor(free);
const round = await pub.readContract({ address: ADDR.feed, abi: feedAbi, functionName: "latestRoundData" });
const price = Number(round[1]) / 1e8;
const sqrtPriceX96 = BigInt(Math.floor(Math.sqrt(price * 1e-12) * 2 ** 96));
await send(`create pool #${free} at $${price.toFixed(2)}`, {
  address: ADDR.hook,
  abi: curiaCreateAbi,
  functionName: "createPoolWithMandate",
  args: [
    ref.key,
    sqrtPriceX96,
    { minFee: 100, maxFee: 10_000, fallbackFee: 3000, delay: 300, window: 60 },
    {
      feed: ADDR.feed, shift: -20, maxAge: 43200, epoch: 300, promoteAfter: 2, targetPpm: 0, minVolume: 20_000_000n,
      probation: { minFee: 2000, maxFee: 4000, delay: 900 }, established: { minFee: 1000, maxFee: 7000, delay: 600 },
    },
    me,
    ADDR.gapPolicy,
  ],
  chain,
} as never);

// 2. Add liquidity, exactly as AddLiquidity.tsx does
const [sqrtP, tick] = (await pub.readContract({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [ref.id] })) as readonly [bigint, number, number, number];
const amount0 = parseUnits("0.002", 18);
const [lower, upper] = rangeAround(tick, ref.key.tickSpacing);
const { liquidity, amount1 } = liquidityFor(amount0, sqrtP, lower, upper);
const now = Math.floor(Date.now() / 1000);
for (const t of [ADDR.weth, ADDR.usdc]) {
  await send(`approve Permit2 ${t === ADDR.weth ? "WETH" : "USDC"}`, { address: t, abi: erc20Abi, functionName: "approve", args: [ADDR.permit2, maxUint256], chain } as never);
  await send(`Permit2 allow PositionManager`, { address: ADDR.permit2, abi: permit2Abi, functionName: "approve", args: [t, ADDR.positionManager, maxUint160, now + 86400 * 30], chain } as never);
}
await send(`add liquidity (0.002 WETH + ${(Number(amount1) / 1e6).toFixed(2)} USDC, ticks ${lower}..${upper})`, {
  address: ADDR.positionManager,
  abi: positionManagerAbi,
  functionName: "modifyLiquidities",
  args: [encodeMint(ref.key, lower, upper, liquidity, (amount0 * 101n) / 100n + 1n, (amount1 * 102n) / 100n + 1n, me), BigInt(now + 600)],
  chain,
} as never);
const liq = await pub.readContract({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getLiquidity", args: [ref.id] });
console.log(`${liq > 0n ? "PASS" : "FAIL"}  pool liquidity ${liq}`);

// 3. Swap, exactly as TradePanel.tsx does
await send("approve router USDC", { address: ADDR.usdc, abi: erc20Abi, functionName: "approve", args: [ADDR.swapRouter, maxUint256], chain } as never);
await send("swap 1 USDC for WETH in the new pool", {
  address: ADDR.swapRouter,
  abi: swapRouterAbi,
  functionName: "swap",
  args: [ref.key, { zeroForOne: false, amountSpecified: -1_000_000n, sqrtPriceLimitX96: 1461446703485210103287273052203988822378723970342n - 1n }, { takeClaims: false, settleUsingBurn: false }, "0x"],
  chain,
} as never);
console.log(`DONE  /app?pool=${free} would show this pool`);
