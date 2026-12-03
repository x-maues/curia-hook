import { DECIMALS } from "./config";

const Q96 = 2 ** 96;

/** USDC per WETH from a sqrt price. */
export const priceFromSqrtX96 = (sqrtPriceX96: bigint) => (Number(sqrtPriceX96) / Q96) ** 2 * 10 ** (DECIMALS.weth - DECIMALS.usdc);

export const pips = (fee: number | bigint | undefined) => (fee === undefined ? "—" : `${(Number(fee) / 10_000).toFixed(2)}%`);

export const usdc = (raw: bigint | number) => Number(raw) / 10 ** DECIMALS.usdc;
export const weth = (raw: bigint | number) => Number(raw) / 10 ** DECIMALS.weth;
