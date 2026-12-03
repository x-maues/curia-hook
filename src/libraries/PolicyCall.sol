// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IFeePolicy, SwapContext} from "../interfaces/IFeePolicy.sol";

/// @notice How Curia calls a policy and turns its answer into a fee. Shared by the hook and PolicyLens, so a backtest
///         runs the exact path a live swap does.
library PolicyCall {
    /// @notice Gas a policy gets per swap. Plenty for arithmetic and a few reads; not enough to be a swap tax.
    uint256 internal constant GAS = 50_000;

    /// @dev STATICCALL with a fixed gas budget, copying at most two words back: a policy cannot write, cannot burn the
    ///      swap's gas, and cannot grief it with a huge return. `ok` is false on revert, out-of-gas, a short return, or
    ///      a fee that is not a uint24.
    function call(IFeePolicy policy, SwapContext memory ctx, bytes32 state)
        internal
        view
        returns (bool ok, uint256 fee, bytes32 next)
    {
        bytes memory data = abi.encodeCall(IFeePolicy.getFee, (ctx, state));
        uint256 budget = GAS;
        assembly ("memory-safe") {
            ok := staticcall(budget, policy, add(data, 0x20), mload(data), 0, 0x40)
            if lt(returndatasize(), 0x40) { ok := 0 }
            fee := mload(0)
            next := mload(0x20)
        }
        if (fee > type(uint24).max) ok = false;
    }

    /// @notice The fee charged: the policy's answer, or the fallback if it failed, held between the floor and the cap.
    function charge(bool ok, uint256 fee, uint24 fallbackFee, uint24 floor, uint24 maxFee)
        internal
        pure
        returns (uint24)
    {
        if (!ok) fee = fallbackFee;
        if (fee < floor) return floor;
        if (fee > maxFee) return maxFee;
        return uint24(fee);
    }
}
