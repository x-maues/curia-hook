// Simulates, against the live chain, the exact calldata the UI builds for its write paths, from the real leader and
// follower addresses. eth_call only: nothing is signed or sent. Run: npx tsx scripts/verify-ui-calls.ts
import { createPublicClient, http, type Address } from "viem";
import { ADDR, CHAIN, LOGS_RPC, POOL_ID, POOL_KEY } from "../src/lib/config";
import { fauloAbi, positionManagerAbi, stateViewAbi } from "../src/lib/abis";
import { encodeBurn, encodeMint } from "../src/lib/posm";
import { amountsForLiquidity, liquidityForWeth, rangeAround } from "../src/lib/math";

const LEADER: Address = "0x629a41677e86e95a500Fc641a6B3929a8b535f38";
const FOLLOWER: Address = "0x595f16d82A4E2EaA5369e2e9Afdad47a3dEA0eE0";
const client = createPublicClient({ chain: CHAIN, transport: http(LOGS_RPC) });
const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);

async function check(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
    console.log(`PASS  ${label}`);
  } catch (e) {
    console.log(`FAIL  ${label}: ${(e as { shortMessage?: string }).shortMessage ?? e}`);
    process.exitCode = 1;
  }
}

const [sqrtPriceX96, tick] = (await client.readContract({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [POOL_ID] })) as [bigint, number];
const s = Number(sqrtPriceX96) / 2 ** 96;

// Leader opens a +-5% position of 0.001 WETH, encoded exactly as LeadPanel does.
const [tl, tu] = rangeAround(tick, 5);
const liquidity = liquidityForWeth(10n ** 15n, s, tl, tu);
const [need0, need1] = amountsForLiquidity(liquidity, s, tl, tu);
await check(`leader mint via PositionManager (liquidity ${liquidity}, ticks ${tl}..${tu})`, () =>
  client.simulateContract({
    account: LEADER,
    address: ADDR.positionManager,
    abi: positionManagerAbi,
    functionName: "modifyLiquidities",
    args: [encodeMint(tl, tu, liquidity, BigInt(Math.ceil(need0 * 1.03)) + 10n, BigInt(Math.ceil(need1 * 1.03)) + 10n, LEADER), deadline],
  }),
);

// Leader closes the live position #8133, encoded exactly as LeadPanel does.
await check("leader burn of #8133 via PositionManager", () =>
  client.simulateContract({ account: LEADER, address: ADDR.positionManager, abi: positionManagerAbi, functionName: "modifyLiquidities", args: [encodeBurn(8133n, LEADER), deadline] }),
);

// Follower pro-rata deposit of ~$5, sized exactly as FollowPanel does.
const [t0, t1, supply] = (await client.readContract({ address: ADDR.hook, abi: fauloAbi, functionName: "totalHoldings", args: [1n] })) as [bigint, bigint, bigint];
const nav = (Number(t0) / 1e18) * 1661 + Number(t1) / 1e6;
const shares = BigInt(Math.floor((Number(supply) * 5) / nav));
const max0 = (t0 * shares) / supply * 102n / 100n + 10n;
const max1 = (t1 * shares) / supply * 102n / 100n + 10n;
await check(`follower pro-rata deposit of ${shares} shares (<= ${max0} wei WETH, ${max1} USDC raw)`, () =>
  client.simulateContract({ account: FOLLOWER, address: ADDR.hook, abi: fauloAbi, functionName: "deposit", args: [1n, shares, max0, max1, FOLLOWER] }),
);

// Follower withdraws half.
const held = (await client.readContract({ address: ADDR.hook, abi: fauloAbi, functionName: "sharesOf", args: [1n, FOLLOWER] })) as bigint;
await check(`follower withdraw of ${held / 2n} shares`, () =>
  client.simulateContract({ account: FOLLOWER, address: ADDR.hook, abi: fauloAbi, functionName: "withdraw", args: [1n, held / 2n, 0n, 0n, FOLLOWER] }),
);

// Anyone can activate.
await check("public activate", () => client.simulateContract({ account: FOLLOWER, address: ADDR.hook, abi: fauloAbi, functionName: "activate", args: [POOL_KEY] }));
