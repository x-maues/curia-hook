// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IFeePolicy, SwapContext} from "../interfaces/IFeePolicy.sol";

/// @title PegPolicy
/// @notice For pairs that should trade at a fixed rate (stablecoins, LSTs): swaps that push the price further from the
///         peg pay a surcharge that grows with the distance, swaps that bring it back pay the base fee.
/// @dev Outside a small deadband, a swap that widens the deviation is either informed (the peg really is moving) or
///      paying for liquidity at the worst moment; either way LPs should be paid more for it. A swap toward the peg is
///      the arbitrage that restores it, and it should stay cheap. Stateless.
contract PegPolicy is IFeePolicy {
    int24 public immutable pegTick;
    uint24 public immutable baseFee;
    uint24 public immutable perTick;
    uint24 public immutable maxSurcharge;
    uint24 public immutable deadband;

    constructor(int24 pegTick_, uint24 baseFee_, uint24 perTick_, uint24 maxSurcharge_, uint24 deadband_) {
        require(baseFee_ <= 1_000_000 && maxSurcharge_ <= 1_000_000, "fee");
        pegTick = pegTick_;
        baseFee = baseFee_;
        perTick = perTick_;
        maxSurcharge = maxSurcharge_;
        deadband = deadband_;
    }

    function getFee(SwapContext calldata ctx, bytes32 state) external view returns (uint24, bytes32) {
        int256 d = int256(ctx.tick) - pegTick;
        // zeroForOne lowers the tick: it widens a deviation that is already at or below the peg.
        bool away = ctx.zeroForOne ? d <= 0 : d >= 0;
        uint256 dist = d >= 0 ? uint256(d) : uint256(-d);
        if (!away || dist <= deadband) return (baseFee, state);
        uint256 surcharge = (dist - deadband) * perTick;
        if (surcharge > maxSurcharge) surcharge = maxSurcharge;
        return (uint24(baseFee + surcharge), state);
    }
}
