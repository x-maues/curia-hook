/**
 * OracleGapPolicy.feeFor, line for line (src/policies/OracleGapPolicy.sol). The gap is the market's price relative to
 * the pool's, in basis points, floored to a whole basis point as the contract does.
 */
export type GapParams = { baseFee: number; deadBps: number; shareBps: number; maxPremium: number; maxAge: number };

/** What the deployment script set. The page prefers the values read from the contract. */
export const DEPLOYED_GAP: GapParams = { baseFee: 3000, deadBps: 40, shareBps: 5000, maxPremium: 7000, maxAge: 3600 };

/** Signed gap in basis points: positive when the market is above the pool. */
export const gapBps = (market: number, pool: number) => (market / pool - 1) * 1e4;

/** `buy` is a swap that receives currency0 (WETH), which pushes the pool's price up. */
export function gapFee(p: GapParams, gap: number, buy: boolean): number {
  const g = Math.floor(Math.abs(gap));
  if (g < p.deadBps) return p.baseFee;
  const marketAbove = gap > 0;
  const closes = buy ? marketAbove : !marketAbove;
  if (!closes) return p.baseFee;
  return p.baseFee + Math.min(Math.floor((g * p.shareBps) / 100), p.maxPremium);
}
