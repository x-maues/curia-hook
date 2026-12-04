// Simulates (eth_call, nothing is sent) exactly what the Create page sends, from a given account, on the real network.
//   npx tsx scripts/sim-create.ts 0xYourAddress
import { BaseError, ContractFunctionRevertedError, createPublicClient, http, type Address } from "viem";
import { unichainSepolia } from "viem/chains";
import { curiaCreateAbi, feedAbi, stateViewAbi } from "../src/lib/abis";
import { ADDR } from "../src/lib/config";
import { DEMO_POOL, refFor } from "../src/lib/pool";

const from = (process.argv[2] ?? "0x629a41677e86e95a500Fc641a6B3929a8b535f38") as Address;
const pub = createPublicClient({ chain: unichainSepolia, transport: http("https://sepolia.unichain.org") });
const candidates = Array.from({ length: 60 }, (_, i) => i + 2).filter((s) => s !== DEMO_POOL.spacing);
const slots = await pub.multicall({ contracts: candidates.map((s) => ({ address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [refFor(s).id] }) as const) });
console.log("multicall results:", slots.slice(0, 3).map((x) => x.status + ":" + String((x.result as readonly bigint[] | undefined)?.[0])));
const free = candidates.find((_, i) => (slots[i].result as readonly [bigint] | undefined)?.[0] === 0n);
console.log("free spacing:", free);
if (free === undefined) process.exit(1);
const round = await pub.readContract({ address: ADDR.feed, abi: feedAbi, functionName: "latestRoundData" });
const price = Number(round[1]) / 1e8;
const sqrtPriceX96 = BigInt(Math.floor(Math.sqrt(price * 1e-12) * 2 ** 96));
try {
  await pub.simulateContract({
    account: from,
    address: ADDR.hook,
    abi: curiaCreateAbi,
    functionName: "createPoolWithMandate",
    args: [
      refFor(free).key,
      sqrtPriceX96,
      { minFee: 100, maxFee: 10_000, fallbackFee: 3000, delay: 300, window: 60 },
      { feed: ADDR.feed, shift: -20, maxAge: 43200, epoch: 300, promoteAfter: 2, targetPpm: 0, minVolume: 20_000_000n, probation: { minFee: 2000, maxFee: 4000, delay: 900 }, established: { minFee: 1000, maxFee: 7000, delay: 600 } },
      from,
      ADDR.gapPolicy.toLowerCase() as Address,
    ],
  });
  console.log(`PASS  createPoolWithMandate would succeed from ${from} (pool #${free})`);
} catch (e) {
  const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : undefined;
  console.log("FAIL ", r instanceof ContractFunctionRevertedError ? r.data?.errorName ?? r.shortMessage : (e as Error).message.slice(0, 400));
}
