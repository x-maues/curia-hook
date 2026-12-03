// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IFeePolicy, SwapContext} from "../interfaces/IFeePolicy.sol";
import {PolicyCall} from "../libraries/PolicyCall.sol";

/// @notice Replays a sequence of swaps through a policy, off-chain via eth_call, the way Curia would have charged them.
///         This is the backtest a pool's LPs see while a proposal waits out its timelock: it runs the policy's deployed
///         bytecode through the hook's own call path, so what it shows is what activation would do.
contract PolicyLens {
    function replay(
        IFeePolicy policy,
        SwapContext[] calldata swaps,
        bytes32 state,
        uint24 fallbackFee,
        uint24 floor,
        uint24 maxFee
    ) external view returns (uint24[] memory fees, bytes32 finalState) {
        fees = new uint24[](swaps.length);
        for (uint256 i; i < swaps.length; ++i) {
            (bool ok, uint256 fee, bytes32 next) = PolicyCall.call(policy, swaps[i], state);
            if (ok) state = next;
            fees[i] = PolicyCall.charge(ok, fee, fallbackFee, floor, maxFee);
        }
        finalState = state;
    }
}
