import { encodeAbiParameters, encodePacked, type Address, type Hex } from "viem";
import type { PoolKeyT } from "./pool";

/** Uniswap v4 PositionManager actions (v4-periphery Actions.sol). */
const MINT_POSITION = 0x02;
const SETTLE_PAIR = 0x0d;
const Q96 = 2n ** 96n;

/** sqrt(1.0001^tick) in Q96. Float precision is plenty for choosing an amount; the PositionManager settles exactly. */
export const sqrtAtTick = (tick: number): bigint => BigInt(Math.floor(Math.sqrt(1.0001 ** tick) * 2 ** 96));

/** A range of about ±pct% around the current tick, on the pool's tick spacing. */
export function rangeAround(tick: number, spacing: number, pct = 30): [number, number] {
  const width = Math.round(Math.log(1 + pct / 100) / Math.log(1.0001));
  return [Math.floor((tick - width) / spacing) * spacing, Math.ceil((tick + width) / spacing) * spacing];
}

/** Liquidity for `amount0` of currency0 in [lower, upper] at the current price, and the currency1 it then needs. */
export function liquidityFor(amount0: bigint, sqrtP: bigint, lower: number, upper: number) {
  const sa = sqrtAtTick(lower);
  const sb = sqrtAtTick(upper);
  const liquidity = (((amount0 * sqrtP) / Q96) * sb) / (sb - sqrtP);
  const amount1 = (liquidity * (sqrtP - sa)) / Q96;
  return { liquidity, amount1 };
}

/** modifyLiquidities calldata: mint one position, then pay for it from the caller (through Permit2). */
export function encodeMint(key: PoolKeyT, lower: number, upper: number, liquidity: bigint, max0: bigint, max1: bigint, owner: Address): Hex {
  const actions = encodePacked(["uint8", "uint8"], [MINT_POSITION, SETTLE_PAIR]);
  const keyType = {
    type: "tuple",
    components: [
      { name: "currency0", type: "address" },
      { name: "currency1", type: "address" },
      { name: "fee", type: "uint24" },
      { name: "tickSpacing", type: "int24" },
      { name: "hooks", type: "address" },
    ],
  } as const;
  const mint = encodeAbiParameters(
    [keyType, { type: "int24" }, { type: "int24" }, { type: "uint256" }, { type: "uint128" }, { type: "uint128" }, { type: "address" }, { type: "bytes" }],
    [key, lower, upper, liquidity, max0, max1, owner, "0x"],
  );
  const settle = encodeAbiParameters([{ type: "address" }, { type: "address" }], [key.currency0, key.currency1]);
  return encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [actions, [mint, settle]]);
}
