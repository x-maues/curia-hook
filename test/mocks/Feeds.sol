// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPriceFeed} from "../../src/interfaces/IPriceFeed.sol";

/// @notice A settable Chainlink-style feed: 8 decimals, like ETH/USD.
contract MockFeed is IPriceFeed {
    int256 public answer;
    uint256 public updatedAt;

    function set(int256 answer_, uint256 updatedAt_) external {
        answer = answer_;
        updatedAt = updatedAt_;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, updatedAt, updatedAt, 1);
    }
}

contract RevertingFeed is IPriceFeed {
    function latestRoundData() external pure returns (uint80, int256, uint256, uint256, uint80) {
        revert("down");
    }
}

/// @notice Burns every unit of gas it is given.
contract GasBurnerFeed is IPriceFeed {
    function latestRoundData() external pure returns (uint80, int256, uint256, uint256, uint80) {
        while (true) {}
        return (0, 0, 0, 0, 0);
    }
}

/// @notice Answers with one word instead of five.
contract ShortFeed {
    fallback() external {
        assembly {
            mstore(0, 4000)
            return(0, 0x20)
        }
    }
}

/// @notice A live feed that spends most of the hook's read budget before answering, so starving the read would work
///         if the hook did not guard it.
contract HungryFeed is IPriceFeed {
    int256 public answer;
    uint256 public updatedAt;
    uint256 public immutable burn;

    constructor(uint256 burn_) {
        burn = burn_;
    }

    function set(int256 answer_, uint256 updatedAt_) external {
        answer = answer_;
        updatedAt = updatedAt_;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        uint256 stop = gasleft() - burn;
        while (gasleft() > stop) {}
        return (1, answer, updatedAt, updatedAt, 1);
    }
}
