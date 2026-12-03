// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IFeePolicy, SwapContext} from "../interfaces/IFeePolicy.sol";

/// @title MomentumPolicy
/// @notice Charges flow that continues the recent price move more than flow that does not.
///
/// @dev On a year of Uniswap v4 ETH/USDC (research/toxicity.py), swaps that continued the last move cost LPs about
///      9 USD per 10k of volume, while small trades and trades against the move were profitable for them. A flat fee
///      undercharges the first and overcharges the rest.
///
///      "Recent" is an anchor tick that decays toward the current tick with a half-life in seconds, not blocks: a block
///      is 12 s on Ethereum and 0.11 s on Robinhood Chain. Within one second the anchor does not move, so splitting an
///      order does not help: each later piece sees the move the earlier ones made and pays more.
///
///          anchor' = tick + (anchor - tick) * 2^(-dt / halfLife)
///          m       = tick - anchor'
///          fee     = base + min(perTick * |m|, maxPremium)          if |m| >= threshold and the swap continues m
///                  = base + clamp(reversePerTick * |m|, ±maxReverse) if |m| >= threshold and it reverses m
///
///      research/policy.py is a line-for-line Python mirror used for backtests; MomentumParityTest
///      (test/Policies.t.sol) pins the two together on generated vectors.
///
///      State: the anchor tick and the time it was last updated, packed into the hook-held word.
contract MomentumPolicy is IFeePolicy {
    struct Params {
        uint24 baseFee;
        uint24 perTick;
        uint24 maxPremium;
        int24 reversePerTick;
        uint24 maxReverse;
        uint24 threshold;
        uint32 halfLife;
    }

    uint24 public immutable baseFee;
    uint24 public immutable perTick;
    uint24 public immutable maxPremium;
    int24 public immutable reversePerTick;
    uint24 public immutable maxReverse;
    uint24 public immutable threshold;
    uint32 public immutable halfLife;

    constructor(Params memory p) {
        require(p.baseFee <= 1_000_000 && p.maxPremium <= 1_000_000 && p.maxReverse <= 1_000_000, "fee");
        require(p.halfLife > 0, "halfLife");
        baseFee = p.baseFee;
        perTick = p.perTick;
        maxPremium = p.maxPremium;
        reversePerTick = p.reversePerTick;
        maxReverse = p.maxReverse;
        threshold = p.threshold;
        halfLife = p.halfLife;
    }

    function params() external view returns (Params memory) {
        return Params(baseFee, perTick, maxPremium, reversePerTick, maxReverse, threshold, halfLife);
    }

    function getFee(SwapContext calldata ctx, bytes32 state) external view returns (uint24 fee, bytes32 newState) {
        (int24 anchor, uint40 at) = unpack(state);
        if (at == 0) (anchor, at) = (ctx.tick, ctx.timestamp);
        anchor = decayedAnchor(anchor, at, ctx.tick, halfLife, ctx.timestamp);
        fee = feeFor(int256(ctx.tick) - anchor, ctx.zeroForOne);
        newState = pack(anchor, ctx.timestamp);
    }

    /// @notice The fee for a swap that sees momentum `m` (current tick minus decayed anchor).
    function feeFor(int256 m, bool zeroForOne) public view returns (uint24) {
        int256 f = int256(uint256(baseFee));
        uint256 size = m >= 0 ? uint256(m) : uint256(-m);
        if (size != 0 && size >= threshold) {
            if (zeroForOne ? m < 0 : m > 0) {
                uint256 premium = size * perTick;
                f += int256(premium < maxPremium ? premium : maxPremium);
            } else {
                int256 adj = int256(size) * reversePerTick;
                int256 cap = int256(uint256(maxReverse));
                f += adj > cap ? cap : adj < -cap ? -cap : adj;
            }
        }
        return f < 0 ? 0 : uint24(uint256(f));
    }

    /// @notice The anchor decayed to `nowTs`. The gap halves once per whole half-life and falls linearly from 1 to 1/2
    ///         inside the current one: exact at each whole half-life, monotone, and gone after 64. (An earlier
    ///         hyperbolic H / (H + dt) kept a fat tail: an hour-old move still charged unrelated flow.)
    function decayedAnchor(int24 anchor, uint40 anchorTime, int24 tick, uint32 h, uint40 nowTs)
        public
        pure
        returns (int24)
    {
        if (nowTs <= anchorTime) return anchor;
        uint256 dt = nowTs - anchorTime;
        uint256 halvings = dt / h;
        if (halvings >= 64) return tick;
        int256 gap = (int256(anchor) - int256(tick)) / int256(1 << halvings);
        gap = gap * int256(2 * uint256(h) - dt % h) / int256(2 * uint256(h));
        return int24(int256(tick) + gap);
    }

    function pack(int24 anchor, uint40 at) public pure returns (bytes32) {
        return bytes32((uint256(uint24(anchor)) << 40) | at);
    }

    function unpack(bytes32 state) public pure returns (int24 anchor, uint40 at) {
        anchor = int24(uint24(uint256(state) >> 40));
        at = uint40(uint256(state));
    }
}
