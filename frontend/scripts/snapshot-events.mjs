// Indexes every Curia event and every Swap/Initialize in the pool, from deployment to now, into src/lib/history.json.
// Public Unichain Sepolia endpoints either prune old logs or cap a request at 1,000 blocks; a one-off script can afford
// the small windows, a browser cannot. The app fetches only what happened after this snapshot.
//   node scripts/snapshot-events.mjs
import { createPublicClient, decodeEventLog, formatLog, http, numberToHex, parseAbi } from "viem";
import { unichainSepolia } from "viem/chains";
import { existsSync, readFileSync, writeFileSync } from "fs";

const curia = JSON.parse(readFileSync("src/lib/curiaAbi.json"));
const pool = parseAbi([
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
  "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)",
]);
const d = JSON.parse(readFileSync("src/lib/deployment.json"));
const client = createPublicClient({ chain: unichainSepolia, transport: http(process.env.RPC ?? "https://1301.rpc.thirdweb.com", { retryCount: 0 }) });
const WINDOW = 1000n;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function retry(f) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await f();
    } catch (e) {
      if (attempt > 8) throw e;
      await sleep(1500 * (attempt + 1)); // public rate limits: back off
    }
  }
}

// Hosted builds (Vercel, CI) ship the committed snapshot: indexing a public endpoint there can be slow or rate-limited.
// Refresh it locally with `npm run snapshot` and commit src/lib/history.json.
if (process.env.VERCEL || process.env.CI) {
  console.log("snapshot skipped on a hosted build; using the committed history.json");
  process.exit(0);
}

let head;
try {
  head = await retry(() => client.getBlockNumber());
} catch (e) {
  // Never block a build on a public endpoint: the app fetches whatever is newer than the snapshot it ships with.
  console.warn(`snapshot skipped (${e.shortMessage ?? e.message}); keeping the existing history.json`);
  process.exit(0);
}
// Incremental: keep a snapshot for this deployment and fetch only the blocks after it.
const prev = existsSync("src/lib/history.json") ? JSON.parse(readFileSync("src/lib/history.json")) : undefined;
const resume = prev?.deployBlock === d.deployBlock && prev?.hook === d.hook;
const out = resume ? prev.events : [];
const startBlock = resume ? BigInt(prev.toBlock.slice(0, -1)) + 1n : BigInt(d.deployBlock);
const times = new Map();
for (let from = startBlock; from <= head; from += WINDOW) {
  const to = from + WINDOW - 1n < head ? from + WINDOW - 1n : head;
  const [a, b] = await Promise.all([
    retry(() => client.getLogs({ address: d.hook, fromBlock: from, toBlock: to })),
    // Raw request: viem's getLogs drops a plain topics filter. This pool's id is the first indexed topic.
    retry(() =>
      client
        .request({ method: "eth_getLogs", params: [{ address: d.poolManager, topics: [null, d.poolId], fromBlock: numberToHex(from), toBlock: numberToHex(to) }] })
        .then((raw) => raw.map((l) => formatLog(l))),
    ),
  ]);
  for (const l of [...a, ...b]) {
    let ev;
    try {
      ev = decodeEventLog({ abi: l.address.toLowerCase() === d.hook.toLowerCase() ? curia : pool, data: l.data, topics: l.topics });
    } catch {
      continue;
    }
    if (ev.args.id !== undefined && ev.args.id.toLowerCase() !== d.poolId.toLowerCase()) continue;
    if (!times.has(l.blockNumber)) {
      times.set(l.blockNumber, l.blockTimestamp ?? (await retry(() => client.getBlock({ blockNumber: l.blockNumber }))).timestamp);
    }
    out.push({
      name: ev.eventName,
      args: Object.fromEntries(Object.entries(ev.args).map(([k, v]) => [k, typeof v === "bigint" ? `${v}n` : v])),
      blockNumber: `${l.blockNumber}n`,
      logIndex: l.logIndex,
      tx: l.transactionHash,
      ts: Number(times.get(l.blockNumber)),
    });
  }
  await sleep(250);
  process.stdout.write(`\r${to} / ${head}: ${out.length} events`);
}
out.sort((x, y) => (x.blockNumber === y.blockNumber ? x.logIndex - y.logIndex : BigInt(x.blockNumber.slice(0, -1)) < BigInt(y.blockNumber.slice(0, -1)) ? -1 : 1));
writeFileSync("src/lib/history.json", JSON.stringify({ hook: d.hook, deployBlock: d.deployBlock, toBlock: `${head}n`, events: out }, null, 1));
console.log(`\nwrote ${out.length} events up to block ${head}`);
