// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice What a fee policy is shown about a swap. Everything is read before the swap executes.
struct SwapContext {
    int24 tick;
    uint160 sqrtPriceX96;
    uint128 liquidity;
    bool zeroForOne;
    int256 amountSpecified;
    uint40 timestamp;
}

/// @notice A pool's pricing logic, plugged into Curia by the pool's curator.
/// @dev Called with a gas cap through STATICCALL on every swap, so a policy cannot write state or call out with value.
///      Instead it gets one word of memory: the hook stores whatever `newState` it returns and hands it back on the next
///      swap. A policy sees `bytes32(0)` the first time it runs in a pool, and again after it is re-activated.
///      The hook clamps the fee to the pool's rails, so a policy never needs to.
interface IFeePolicy {
    function getFee(SwapContext calldata ctx, bytes32 state) external view returns (uint24 fee, bytes32 newState);
}
