import { createContext, useContext } from "react";
import { encodeAbiParameters, getAddress, isAddress, keccak256, type Address, type Hex } from "viem";
import deployment from "./deployment.json";

/**
 * Which Curia pool a page is showing. A pool is identified by its two tokens and its tick spacing (the hook and the
 * dynamic-fee flag are the same for every Curia pool). WETH/USDC is the default pair; any other pair is "custom".
 */
export type PoolKeyT = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };
export type PoolRef = { key: PoolKeyT; id: Hex; spacing: number; demo: boolean; custom: boolean };

const WETH = getAddress(deployment.weth);
const USDC = getAddress(deployment.usdc);

/** Uniswap orders a pool's tokens by address. */
export const sortTokens = (a: Address, b: Address): [Address, Address] => (BigInt(a) < BigInt(b) ? [a, b] : [b, a]);

export const keyFor = (spacing: number, a: Address = WETH, b: Address = USDC): PoolKeyT => {
  const [currency0, currency1] = sortTokens(getAddress(a), getAddress(b));
  return { currency0, currency1, fee: deployment.fee, tickSpacing: spacing, hooks: deployment.hook as Address };
};

/** Uniswap v4's PoolId: keccak256 of the ABI-encoded key. */
export const idFor = (k: PoolKeyT): Hex =>
  keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
      [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks],
    ),
  );

export const refFor = (spacing: number, a?: Address, b?: Address): PoolRef => {
  const key = keyFor(spacing, a, b);
  const custom = !(key.currency0 === WETH && key.currency1 === USDC);
  return { key, id: idFor(key), spacing, custom, demo: !custom && spacing === deployment.tickSpacing };
};

/** Readable names for the default tokens in URLs; any other token is its address. */
const ALIAS: Record<string, Address> = { weth: WETH, usdc: USDC };
const nameOf = (a: Address) => (a === WETH ? "weth" : a === USDC ? "usdc" : a.toLowerCase());

/** Every pool's URL segment has one shape: `<token0>-<token1>-<tick spacing>`, e.g. "weth-usdc-60". */
export const slugFor = (r: PoolRef) => `${nameOf(r.key.currency0)}-${nameOf(r.key.currency1)}-${r.spacing}`;

/** The inverse of slugFor. Also accepts the old bare "60" form, which the page then forwards to the full one. */
export function refFromSlug(slug: string | undefined): PoolRef | undefined {
  if (!slug) return undefined;
  const parts = slug.toLowerCase().split("-");
  const spacing = Number(parts[parts.length - 1]);
  if (!Number.isInteger(spacing) || spacing < 1 || spacing > 16383) return undefined;
  if (parts.length === 1) return refFor(spacing);
  if (parts.length !== 3) return undefined;
  const [a, b] = parts.slice(0, 2).map((t) => ALIAS[t] ?? (isAddress(t) ? getAddress(t) : undefined));
  if (!a || !b || a === b) return undefined;
  return refFor(spacing, a, b);
}

export type View = "overview" | "curate" | "trade";

/** A pool's page, optionally on one of its tabs. */
export const poolPath = (r: PoolRef, view: View = "overview") => `/pools/${slugFor(r)}${view === "overview" ? "" : `/${view}`}`;

/** Custom-pair pools this browser created: the chain can't be searched for them without an indexer. */
const MINE = "curia.myPools";
export const rememberPool = (r: PoolRef) => {
  const all = myPools().filter((p) => p.id !== r.id);
  localStorage.setItem(MINE, JSON.stringify([{ id: r.id, spacing: r.spacing, t0: r.key.currency0, t1: r.key.currency1 }, ...all]));
};
export const myPools = (): { id: Hex; spacing: number; t0: Address; t1: Address }[] => {
  try {
    return JSON.parse(localStorage.getItem(MINE) ?? "[]");
  } catch {
    return [];
  }
};

export const DEMO_POOL = refFor(deployment.tickSpacing);
export const DEMO_PATH = poolPath(DEMO_POOL);
export const PoolContext = createContext<PoolRef>(DEMO_POOL);
export const usePoolRef = () => useContext(PoolContext);
