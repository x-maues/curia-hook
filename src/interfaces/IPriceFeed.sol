// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice The read side of a Chainlink price feed (AggregatorV3Interface), all Curia uses.
interface IPriceFeed {
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}
