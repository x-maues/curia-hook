// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IFeePolicy, SwapContext} from "../../src/interfaces/IFeePolicy.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";

/// @notice Returns whatever fee it is set to, and counts the swaps it has priced in its state word.
contract SettablePolicy is IFeePolicy {
    uint256 public fee;

    constructor(uint256 fee_) {
        fee = fee_;
    }

    function set(uint256 fee_) external {
        fee = fee_;
    }

    function getFee(SwapContext calldata, bytes32 state) external view returns (uint24, bytes32) {
        uint256 f = fee;
        bytes32 next = bytes32(uint256(state) + 1);
        assembly {
            mstore(0, f) // deliberately unchecked: lets a test return a "fee" that does not fit a uint24
            mstore(0x20, next)
            return(0, 0x40)
        }
    }
}

contract RevertingPolicy is IFeePolicy {
    function getFee(SwapContext calldata, bytes32) external pure returns (uint24, bytes32) {
        revert("broken");
    }
}

/// @notice Burns every unit of gas it is given.
contract GasBurnerPolicy is IFeePolicy {
    function getFee(SwapContext calldata, bytes32) external pure returns (uint24, bytes32) {
        while (true) {}
        return (0, 0);
    }
}

/// @notice Returns one word instead of two.
contract ShortReturnPolicy {
    fallback() external {
        assembly {
            mstore(0, 500)
            return(0, 0x20)
        }
    }
}

/// @notice Returns a valid fee followed by a megabyte of padding: copying it all back would cost the swap a fortune.
contract ReturnBombPolicy {
    fallback() external {
        assembly {
            mstore(0, 500)
            return(0, 1000000)
        }
    }
}

/// @notice Tries to write state, which STATICCALL forbids.
contract WriterPolicy {
    uint256 public writes;

    function getFee(SwapContext calldata, bytes32 state) external returns (uint24, bytes32) {
        ++writes;
        return (100, state);
    }
}

/// @notice Tries to re-enter the hook mid-swap.
contract ReentrantPolicy is IFeePolicy {
    address public immutable hook;
    PoolKey internal key;

    constructor(address hook_, PoolKey memory key_) {
        hook = hook_;
        key = key_;
    }

    function getFee(SwapContext calldata, bytes32 state) external view returns (uint24, bytes32) {
        (bool ok,) = hook.staticcall(abi.encodeWithSignature("activate((address,address,uint24,int24,address))", key));
        return (ok ? 100 : 9000, state);
    }
}

/// @notice A legitimate but expensive policy: spends about `burn` gas, then charges `fee`.
contract GasHungryPolicy is IFeePolicy {
    uint24 public immutable fee;
    uint256 public immutable burn;

    constructor(uint24 fee_, uint256 burn_) {
        fee = fee_;
        burn = burn_;
    }

    function getFee(SwapContext calldata, bytes32 state) external view returns (uint24, bytes32) {
        uint256 stop = gasleft() - burn;
        while (gasleft() > stop) {}
        return (fee, state);
    }
}
