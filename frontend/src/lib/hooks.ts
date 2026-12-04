import { useEffect, useState } from "react";
import { useReadContracts } from "wagmi";
import { createPublicClient, decodeEventLog, formatLog, http, numberToHex, type Address, type Hex, type Log } from "viem";
import { ADDR, CHAIN, DEPLOY_BLOCK, LOGS_RPC } from "./config";
import { DEMO_POOL, usePoolRef } from "./pool";
import { curiaAbi, feedAbi, poolManagerEventsAbi, stateViewAbi } from "./abis";
import { priceFromSqrtX96 } from "./math";
import history from "./history.json";

const POLL = 5_000;

export type Era = { policy: Address; start: number; swaps: bigint; markout: bigint; volume: bigint };
export type Proposal = { policy: Address; floor: number; eta: number };
export type Tier = { minFee: number; maxFee: number; delay: number };
export type Mandate = {
  feed: Address;
  shift: number;
  maxAge: number;
  epoch: number;
  promoteAfter: number;
  targetPpm: number;
  minVolume: bigint;
  probation: Tier;
  established: Tier;
  seatAfter: number;
};
export type Standing = { tier: number; streak: number; epochStart: number; unscored: boolean; markout: bigint; volume: bigint; strikes: number };

export function usePool() {
  const ref = usePoolRef();
  const POOL_ID = ref.id;
  const POOL_KEY = ref.key;
  const hook = { address: ADDR.hook, abi: curiaAbi } as const;
  const { data, refetch } = useReadContracts({
    contracts: [
      { address: ADDR.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [POOL_ID] },
      { address: ADDR.stateView, abi: stateViewAbi, functionName: "getLiquidity", args: [POOL_ID] },
      { ...hook, functionName: "pricing", args: [POOL_ID] },
      { ...hook, functionName: "governance", args: [POOL_ID] },
      { ...hook, functionName: "proposal", args: [POOL_ID] },
      { ...hook, functionName: "curatorProposal", args: [POOL_ID] },
      { ...hook, functionName: "eras", args: [POOL_ID] },
      { ...hook, functionName: "policyState", args: [POOL_ID] },
      { ...hook, functionName: "quote", args: [POOL_KEY, true, 0n] },
      { ...hook, functionName: "quote", args: [POOL_KEY, false, 0n] },
      { ...hook, functionName: "maturingBucket", args: [POOL_ID] },
      { ...hook, functionName: "openBucket", args: [POOL_ID] },
      { ...hook, functionName: "standing", args: [POOL_ID] },
      { ...hook, functionName: "mandate", args: [POOL_ID] },
      { ...hook, functionName: "top", args: [POOL_ID] },
      { address: ADDR.feed, abi: feedAbi, functionName: "latestRoundData" },
      { ...hook, functionName: "seatOpen", args: [POOL_ID] },
    ],
    query: { refetchInterval: POLL },
  });
  const r = (i: number) => data?.[i]?.result as never;
  const slot0 = r(0) as readonly [bigint, number, number, number] | undefined;
  const pricing = r(2) as readonly [Address, number, number, number] | undefined;
  const gov = r(3) as readonly [Address, number, number, number] | undefined;
  const prop = r(4) as readonly [Address, number, number] | undefined;
  const curProp = r(5) as readonly [Address, number] | undefined;
  const eras = r(6) as readonly { policy: Address; start: number; swaps: bigint; markout: bigint; volume: bigint }[] | undefined;
  const st = r(12) as readonly [number, number, number, boolean, bigint, bigint, number] | undefined;
  const md = r(13) as
    | { feed: Address; shift: number; maxAge: number; epoch: number; promoteAfter: number; targetPpm: number; minVolume: bigint; probation: Tier; established: Tier; seatAfter: number }
    | undefined;
  const top = r(14) as readonly [number, number, number] | undefined;
  const round = r(15) as readonly [bigint, bigint, bigint, bigint, bigint] | undefined;
  const hasMandate = !!md && md.feed !== "0x0000000000000000000000000000000000000000";
  const bucket = (x: readonly [bigint, bigint, number, number] | undefined) => (x ? { start: Number(x[2]), era: Number(x[3]) } : undefined);
  return {
    sqrtPriceX96: slot0?.[0],
    tick: slot0?.[1],
    price: slot0 && !ref.custom ? priceFromSqrtX96(slot0[0]) : undefined,
    liquidity: r(1) as bigint | undefined,
    policy: pricing?.[0],
    floor: pricing?.[1],
    minFee: pricing?.[2],
    maxFee: pricing?.[3],
    curator: gov?.[0],
    fallbackFee: gov?.[1],
    delay: gov?.[2],
    window: gov?.[3],
    proposal: prop && prop[2] !== 0 ? ({ policy: prop[0], floor: prop[1], eta: Number(prop[2]) } as Proposal) : undefined,
    curatorProposal: curProp && curProp[1] !== 0 ? { curator: curProp[0], eta: Number(curProp[1]) } : undefined,
    eras: eras?.map((e) => ({ ...e, start: Number(e.start) })) as Era[] | undefined,
    policyState: r(7) as Hex | undefined,
    sellFee: r(8) as number | undefined,
    buyFee: r(9) as number | undefined,
    maturing: bucket(r(10)),
    open: bucket(r(11)),
    standing: st ? ({ tier: Number(st[0]), streak: Number(st[1]), epochStart: Number(st[2]), unscored: st[3], markout: st[4], volume: st[5], strikes: Number(st[6] ?? 0) } as Standing) : undefined,
    seatOpen: r(16) as boolean | undefined,
    mandate: hasMandate
      ? ({ ...md, shift: Number(md.shift), maxAge: Number(md.maxAge), epoch: Number(md.epoch), promoteAfter: Number(md.promoteAfter), targetPpm: Number(md.targetPpm), seatAfter: Number(md.seatAfter ?? 0) } as Mandate)
      : undefined,
    rails: top ? ({ minFee: Number(top[0]), maxFee: Number(top[1]), delay: Number(top[2]) } as Tier) : undefined,
    /** Chainlink ETH/USD: 8 decimals. */
    market: round ? { price: Number(round[1]) / 1e8, updatedAt: Number(round[3]) } : undefined,
    refetch,
    key: ref.key,
    id: ref.id,
    ref,
  };
}

export function useNow() {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

// -------------------------------------------------------------------------------------------------------------------
// Event history: a build-time snapshot (scripts/snapshot-events.mjs) plus whatever has happened since.
// -------------------------------------------------------------------------------------------------------------------

export type Ev = {
  name: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  logIndex: number;
  tx: Hex;
  ts: number;
};

type Snap = { hook?: string; deployBlock?: number; toBlock: string; events: { name: string; args: Record<string, unknown>; blockNumber: string; logIndex: number; tx: Hex; ts: number }[] };

/** The snapshot stores bigints as "123n" strings, since JSON has no bigint. */
const revive = (v: unknown): unknown => (typeof v === "string" && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v);

const snapshot: Ev[] = (history as Snap).events.map((e) => ({
  ...e,
  args: Object.fromEntries(Object.entries(e.args).map(([k, v]) => [k, revive(v)])),
  blockNumber: BigInt(e.blockNumber.replace("n", "")),
}));
const snapshotTo = BigInt((history as Snap).toBlock.replace("n", ""));

const logs = createPublicClient({ chain: CHAIN, transport: http(LOGS_RPC) });

function decode(l: Log, poolId: Hex): Ev | undefined {
  const abi = l.address.toLowerCase() === ADDR.hook.toLowerCase() ? curiaAbi : poolManagerEventsAbi;
  try {
    const d = decodeEventLog({ abi, data: l.data, topics: l.topics }) as unknown as { eventName: string; args: Record<string, unknown> };
    if (typeof d.args.id === "string" && d.args.id.toLowerCase() !== poolId.toLowerCase()) return undefined;
    const ts = (l as Log & { blockTimestamp?: bigint }).blockTimestamp;
    return { name: d.eventName, args: d.args, blockNumber: l.blockNumber!, logIndex: l.logIndex!, tx: l.transactionHash!, ts: ts ? Number(ts) : 0 };
  } catch {
    return undefined;
  }
}

const CHUNK = 4_000n; // the endpoint serves only recent history, in modest ranges
const RECENT = 4_000n; // about an hour of Unichain blocks

async function fetchRange(from: bigint, to: bigint, poolId: Hex): Promise<Ev[]> {
  const [hookLogs, pmLogs] = await Promise.all([
    logs.getLogs({ address: ADDR.hook, fromBlock: from, toBlock: to }),
    // Raw request: viem's getLogs has no plain topic filter, and this pool's id is the first indexed topic.
    logs
      .request({ method: "eth_getLogs", params: [{ address: ADDR.poolManager, topics: [null, poolId], fromBlock: numberToHex(from), toBlock: numberToHex(to) }] })
      .then((raw) => raw.map((l) => formatLog(l))),
  ]);
  const evs = [...hookLogs, ...pmLogs].map((l) => decode(l, poolId)).filter((e): e is Ev => !!e);
  // Fill in timestamps an endpoint left out.
  const missing = [...new Set(evs.filter((e) => !e.ts).map((e) => e.blockNumber))];
  const times = new Map<bigint, number>();
  await Promise.all(missing.map(async (b) => times.set(b, Number((await logs.getBlock({ blockNumber: b })).timestamp))));
  return evs.map((e) => (e.ts ? e : { ...e, ts: times.get(e.blockNumber) ?? 0 }));
}

// Everything fetched per pool, kept across polls so each poll only asks for new blocks. The demo pool starts from the
// build-time snapshot; any other pool from the hook's deployment.
const caches = new Map<string, { fetched: Ev[]; fetchedTo: bigint }>();

async function catchUp(poolId: Hex, demo: boolean): Promise<Ev[]> {
  let c = caches.get(poolId);
  if (!c) {
    c = { fetched: [], fetchedTo: demo && snapshotTo > DEPLOY_BLOCK ? snapshotTo : DEPLOY_BLOCK };
    caches.set(poolId, c);
  }
  const head = await logs.getBlockNumber();
  while (c.fetchedTo < head) {
    const to = c.fetchedTo + CHUNK < head ? c.fetchedTo + CHUNK : head;
    try {
      c.fetched = c.fetched.concat(await fetchRange(c.fetchedTo + 1n, to, poolId));
      c.fetchedTo = to;
    } catch (e) {
      // Free endpoints prune old history. Keep what is still served: the most recent blocks.
      const recent = head - RECENT;
      if (c.fetchedTo >= recent) throw e;
      c.fetchedTo = recent;
    }
  }
  return c.fetched;
}

/** Every Curia event and every Swap/Initialize in this pool, oldest first. */
export function useHistory() {
  const ref = usePoolRef();
  const base = ref.id === DEMO_POOL.id ? snapshot : [];
  const [events, setEvents] = useState<Ev[]>(base);
  const [live, setLive] = useState(false);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const fresh = await catchUp(ref.id, ref.demo);
        if (stop) return;
        const seen = new Set<string>();
        const all = [...base, ...fresh].filter((e) => {
          const k = `${e.tx}:${e.logIndex}`;
          return seen.has(k) ? false : (seen.add(k), true);
        });
        all.sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
        setEvents(all);
        setLive(true);
      } catch {
        setLive(false);
      }
    };
    setEvents(base);
    tick();
    const t = setInterval(tick, 12_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref.id]);
  return { events, live };
}

export type SwapCtx = {
  tick: number;
  sqrtPriceX96: bigint;
  liquidity: bigint;
  zeroForOne: boolean;
  amountSpecified: bigint;
  timestamp: number;
  // what actually happened
  fee: number;
  amount0: bigint;
  amount1: bigint;
  tx: Hex;
};

/**
 * What each swap's policy call saw, rebuilt from events: the price and tick before a swap are where the previous one left
 * them (or where the pool was initialized). The amount is taken as exact-in, which the shipped policies do not read.
 */
export function swapContexts(events: Ev[]): SwapCtx[] {
  let price: bigint | undefined;
  let tick: number | undefined;
  const out: SwapCtx[] = [];
  for (const e of events) {
    if (e.name === "Initialize") {
      price = e.args.sqrtPriceX96 as bigint;
      tick = Number(e.args.tick);
    } else if (e.name === "Swap") {
      const a0 = e.args.amount0 as bigint;
      const a1 = e.args.amount1 as bigint;
      // amount0 is the swapper's delta: negative means they paid token0 in.
      const zeroForOne = a0 < 0n;
      if (price !== undefined && tick !== undefined) {
        out.push({
          tick,
          sqrtPriceX96: price,
          liquidity: e.args.liquidity as bigint,
          zeroForOne,
          amountSpecified: zeroForOne ? a0 : a1,
          timestamp: e.ts,
          fee: Number(e.args.fee),
          amount0: a0,
          amount1: a1,
          tx: e.tx,
        });
      }
      price = e.args.sqrtPriceX96 as bigint;
      tick = Number(e.args.tick);
    }
  }
  return out;
}
