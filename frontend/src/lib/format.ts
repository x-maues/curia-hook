import { DECIMALS, EXPLORER } from "./config";

export const fmtUsd = (v: number | undefined, digits = 2) =>
  v === undefined ? "—" : v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: digits, minimumFractionDigits: digits });

export const fmtNum = (v: number | undefined, digits = 4) =>
  v === undefined ? "—" : v.toLocaleString("en-US", { maximumFractionDigits: digits });

export const fmtWeth = (raw: bigint | number | undefined, digits = 5) =>
  raw === undefined ? "—" : `${fmtNum(Number(raw) / 10 ** DECIMALS.weth, digits)} WETH`;

export const fmtUsdc = (raw: bigint | number | undefined, digits = 2) =>
  raw === undefined ? "—" : `${fmtNum(Number(raw) / 10 ** DECIMALS.usdc, digits)} USDC`;

export const short = (s: string, n = 4) => (s.length > 2 * n + 2 ? `${s.slice(0, n + 2)}…${s.slice(-n)}` : s);

export const txUrl = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const addrUrl = (a: string) => `${EXPLORER}/address/${a}`;

export const fmtLiquidity = (l: bigint | undefined) => (l === undefined || l === 0n ? "—" : Number(l).toExponential(3));
