// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IFeePolicy, SwapContext} from "../interfaces/IFeePolicy.sol";

/// @notice One fee for every swap: what a vanilla pool charges. The usual starting point, and the baseline every other
///         policy's scorecard is read against.
contract StaticFeePolicy is IFeePolicy {
    uint24 public immutable fee;

    constructor(uint24 fee_) {
        require(fee_ <= 1_000_000, "fee");
        fee = fee_;
    }

    function getFee(SwapContext calldata, bytes32 state) external view returns (uint24, bytes32) {
        return (fee, state);
    }
}
