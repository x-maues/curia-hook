/**
 * A line-for-line mirror of MomentumPolicy.sol, used to draw curves and run the hero simulation. The contract is the
 * authority; MomentumParityTest holds the Python mirror to it, and this follows the same arithmetic.
 */
export type MomentumParams = {
  baseFee: number;
  perTick: number;
  maxPremium: number;
  reversePerTick: number;
  maxReverse: number;
  threshold: number;
  halfLife: number;
};

/** The parameters the deployed policy was constructed with (script/Deploy.s.sol). Read live where possible. */
export const DEPLOYED_MOMENTUM: MomentumParams = {
  baseFee: 3000,
  perTick: 25,
  maxPremium: 7500,
  reversePerTick: -5,
  maxReverse: 500,
  threshold: 5,
  halfLife: 120,
};

/** m = tick − anchor. zeroForOne sells token0 (WETH), which pushes the tick down. */
export function feeFor(p: MomentumParams, m: number, zeroForOne: boolean): number {
  let f = p.baseFee;
  const size = Math.abs(m);
  if (size !== 0 && size >= p.threshold) {
    if (zeroForOne ? m < 0 : m > 0) {
      f += Math.min(size * p.perTick, p.maxPremium);
    } else {
      const adj = size * p.reversePerTick;
      f += Math.max(-p.maxReverse, Math.min(p.maxReverse, adj));
    }
  }
  return Math.max(0, f);
}

/** Solidity's int division truncates toward zero. */
const tdiv = (a: number, b: number) => Math.trunc(a / b);

export function decayedAnchor(anchor: number, at: number, tick: number, h: number, now: number): number {
  if (now <= at) return anchor;
  const dt = now - at;
  const halvings = Math.floor(dt / h);
  if (halvings >= 64) return tick;
  let gap = tdiv(anchor - tick, 2 ** halvings);
  gap = tdiv(gap * (2 * h - (dt % h)), 2 * h);
  return tick + gap;
}

/** The policy's 32-byte state word: anchor tick (int24) above a 40-bit timestamp. */
export function unpack(state: string | undefined): { anchor: number; at: number } | undefined {
  if (!state) return undefined;
  const v = BigInt(state);
  const at = Number(v & ((1n << 40n) - 1n));
  let anchor = Number((v >> 40n) & 0xffffffn);
  if (anchor >= 0x800000) anchor -= 0x1000000;
  return at === 0 ? undefined : { anchor, at };
}

export const clamp = (fee: number, floor: number, max: number) => Math.min(max, Math.max(floor, fee));

/** Ticks between the pool's price and the policy's anchor right now, from the state word the hook stores. */
export function liveMomentum(state: string | undefined, tick: number | undefined, now: number, halfLife: number): number | undefined {
  const s = unpack(state);
  if (!s || tick === undefined) return undefined;
  return tick - decayedAnchor(s.anchor, s.at, tick, halfLife, now);
}
