// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IFeePolicy, SwapContext} from "../interfaces/IFeePolicy.sol";
import {IPriceFeed} from "../interfaces/IPriceFeed.sol";
import {OraclePrice} from "../libraries/OraclePrice.sol";

/// @title OracleGapPolicy
/// @notice Charges a share of the gap between the pool's price and the market's, on swaps that close it.
/// @dev A swap that moves the pool toward the market price is closing a mispricing that exists only in this pool, so
///      an arbitrageur cannot take it to the pool next door. Ordinary flow, trading when the pool matches the market,
///      pays the base fee. On a year of Uniswap v4 ETH/USDC this beat a flat fee even with a cheaper pool next door,
///      out of sample, where momentum and size premiums did not (research/FINDINGS.md #18, research/oracle_gap.py,
///      which prices swaps with this formula).
///
///      Charging *part* of the gap matters: the arbitrageur keeps the rest, so the pool still gets corrected.
///      If the feed is stale, reverts or answers nonsense, every swap pays the base fee. Stateless.
contract OracleGapPolicy is IFeePolicy {
    IPriceFeed public immutable feed;
    int8 public immutable shift; // decimals(currency1) - decimals(currency0) - decimals(feed)
    uint32 public immutable maxAge; // seconds; an older answer is ignored
    uint24 public immutable baseFee; // pips
    uint24 public immutable deadBps; // gaps smaller than this pay the base fee
    uint16 public immutable shareBps; // the share of the gap charged, in basis points of the gap (5_000 = half)
    uint24 public immutable maxPremium; // pips

    struct Params {
        IPriceFeed feed;
        int8 shift;
        uint32 maxAge;
        uint24 baseFee;
        uint24 deadBps;
        uint16 shareBps;
        uint24 maxPremium;
    }

    constructor(Params memory p) {
        require(address(p.feed).code.length != 0, "feed");
        require(p.shareBps < 10_000, "share"); // charging the whole gap would stop the pool being corrected
        require(p.baseFee <= 1_000_000 && p.maxPremium <= 1_000_000, "fee");
        feed = p.feed;
        shift = p.shift;
        maxAge = p.maxAge;
        baseFee = p.baseFee;
        deadBps = p.deadBps;
        shareBps = p.shareBps;
        maxPremium = p.maxPremium;
    }

    function getFee(SwapContext calldata ctx, bytes32 state) external view returns (uint24, bytes32) {
        (bool ok, uint256 market) = OraclePrice.read(feed, shift, maxAge, ctx.timestamp);
        if (!ok) return (baseFee, state);
        (uint256 gap, bool marketAbove) = OraclePrice.gapBps(market, ctx.sqrtPriceX96);
        return (feeFor(gap, marketAbove, ctx.zeroForOne), state);
    }

    /// @notice The fee for a swap facing a `gap` (basis points) with the market above or below the pool.
    ///         Selling currency0 (zeroForOne) pushes the price down, so it closes the gap when the market is below.
    function feeFor(uint256 gap, bool marketAbove, bool zeroForOne) public view returns (uint24) {
        if (gap < deadBps) return baseFee;
        bool closes = zeroForOne ? !marketAbove : marketAbove;
        if (!closes) return baseFee;
        uint256 premium = gap * shareBps / 100; // gap bp x share / 10_000, in pips (1 bp = 100 pips)
        if (premium > maxPremium) premium = maxPremium;
        return uint24(baseFee + premium);
    }
}
