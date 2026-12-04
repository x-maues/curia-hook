// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseHook} from "@openzeppelin/uniswap-hooks/base/BaseHook.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {IFeePolicy, SwapContext} from "./interfaces/IFeePolicy.sol";
import {IPriceFeed} from "./interfaces/IPriceFeed.sol";
import {PolicyCall} from "./libraries/PolicyCall.sol";
import {OraclePrice} from "./libraries/OraclePrice.sol";

/// @title Curia
/// @notice Curated fee policy for Uniswap v4 pools. A pool's curator can change how its swaps are priced, without the
///         pool's liquidity moving and without anyone having to trust them with it.
///
/// @dev ## Why this cannot touch funds
///
/// The hook's permissions are beforeInitialize, beforeSwap and afterSwap, and no delta-returning flag. Those bits are
/// part of its address, so no curator, policy or upgrade can ever make it take a token, change a swap's amounts, or
/// stand between an LP and their liquidity. All a curator controls is the LP fee, inside rails fixed when the pool was
/// created.
///
/// ## Who controls what
///
/// - **Creator** (`createPool`, once): the rails. A fee range, a fallback fee, the timelock for changes, the window
///   the scorecard marks at. Never changeable.
/// - **Curator**: proposes a new policy (any `IFeePolicy` contract) and/or a new fee floor. It applies only after the
///   timelock, executed by anyone, so every LP sees it coming and can leave first. The one thing a curator can do at
///   once is *raise* the floor: protective changes are instant, loosening ones wait. Raising the floor also cancels a
///   queued proposal, so an emergency cannot be undone by something queued before it.
/// - **Anyone**: executes due proposals. Handing curation to `address(0)` freezes the pool's pricing for good.
///
/// ## The scorecard
///
/// Every swap's LP-side flows go into a time bucket. When a bucket is one `window` old it is closed, and when the next
/// one closes (at least another `window` later) it is valued at a later price: LP flows marked at a later price, the
/// same "markout" a market maker uses. A negative markout means LPs traded with someone who knew more. Results accrue
/// per policy era, so each policy's record is kept separately and cannot be rewritten. If the pool has a price feed,
/// buckets are valued at the market's price rather than the pool's own, so no trade in the pool can move its own mark.
///
/// ## Earned authority (optional, `createPoolWithMandate`)
///
/// The creator can make the curator's authority depend on that record. A curator starts on probation, with a narrow
/// fee range and a long notice period. Each `epoch` the hook scores the LPs' market-valued markout against a target the
/// creator set. `promoteAfter` epochs in a row on target move the curator up a tier; one epoch below it moves them
/// down and cancels anything they have queued. An epoch in which the feed failed counts for nothing. One with too
/// little flow counts for nothing on probation and as a miss above it, so a curator cannot hold a tier by pricing flow
/// away. The top tier is the creator's rails, so earned authority never exceeds them. A new curator starts on
/// probation: authority belongs to the curator who earned it, not to the pool.
///
/// The seat itself can be lost. Each losing epoch that ends on probation is a strike, and climbing out clears them. With
/// `seatAfter` strikes (chosen by the creator; 0 = never) the seat opens and anyone may `claimSeat`, starting on
/// probation like every new curator.
contract CuriaHook is BaseHook {
    using StateLibrary for IPoolManager;

    uint24 public constant MAX_FEE = 100_000; // 10%
    uint32 public constant MIN_DELAY = 5 minutes;
    uint32 public constant MAX_DELAY = 30 days;
    uint32 public constant MIN_WINDOW = 1 minutes;
    uint32 public constant MAX_WINDOW = 1 days;

    /// @dev One rung of the authority ladder: the fee range a curator may use and the notice their changes wait.
    struct Tier {
        uint24 minFee;
        uint24 maxFee;
        uint32 delay;
    }

    /// @dev Fixed at creation. `feed` prices currency0 in currency1 (ETH/USD for WETH/USDC); `shift` is
    ///      decimals(currency1) - decimals(currency0) - decimals(feed). The rails are the top tier.
    struct Mandate {
        IPriceFeed feed;
        int8 shift;
        uint32 maxAge;
        uint32 epoch;
        uint16 promoteAfter;
        int32 targetPpm; // an epoch is on target when markout >= targetPpm * volume / 1e6 (can be negative)
        uint128 minVolume; // currency1, raw: an epoch with less counts for nothing
        Tier probation;
        Tier established;
        uint16 seatAfter; // strikes on probation before anyone may claim the curator's seat; 0 = never
    }

    /// @dev The curator's standing and the epoch being scored. Two slots.
    struct Standing {
        uint8 tier; // 0 probation, 1 established, 2 the creator's rails
        uint16 streak;
        uint40 epochStart;
        bool unscored; // the feed failed while marking this epoch
        int128 markout;
        uint128 volume;
        uint16 strikes; // losing epochs that ended on probation since the curator last climbed out of it
    }

    enum Outcome {
        Unscored,
        OnTarget,
        Missed
    }

    struct Rails {
        uint24 minFee;
        uint24 maxFee;
        uint24 fallbackFee; // charged when the policy reverts, runs out of gas or returns garbage
        uint32 delay;
        uint32 window;
    }

    /// @dev Read on every swap: one slot.
    struct Pricing {
        IFeePolicy policy;
        uint24 floor;
        uint24 minFee;
        uint24 maxFee;
    }

    struct Governance {
        address curator;
        uint24 fallbackFee;
        uint32 delay;
        uint32 window;
    }

    struct Proposal {
        IFeePolicy policy;
        uint24 floor;
        uint40 eta;
    }

    struct CuratorProposal {
        address curator;
        uint40 eta;
    }

    struct Bucket {
        int128 lp0;
        int128 lp1;
        uint40 start;
        uint32 era;
        uint128 volume; // |currency1 flow|, so the epoch knows how much flow its markout came from
    }

    struct Era {
        IFeePolicy policy;
        uint40 start;
        uint56 swaps;
        int256 markout; // in currency1 units
        uint256 volume; // |currency1 flow|, the denominator for markout per unit of volume
    }

    mapping(PoolId => Pricing) public pricing;
    mapping(PoolId => Governance) public governance;
    mapping(PoolId => bytes32) public policyState;
    mapping(PoolId => Proposal) public proposal;
    mapping(PoolId => CuratorProposal) public curatorProposal;
    mapping(PoolId => Bucket) public openBucket;
    mapping(PoolId => Bucket) public maturingBucket;
    mapping(PoolId => Era[]) internal _eras;
    mapping(PoolId => Mandate) internal _mandate;
    mapping(PoolId => Tier) public top; // the creator's rails, the highest tier
    mapping(PoolId => Standing) public standing;

    event PoolCreated(PoolId indexed id, address indexed curator, IFeePolicy policy, Rails rails);
    event PolicyProposed(PoolId indexed id, IFeePolicy policy, uint24 floor, uint40 eta);
    event PolicyActivated(PoolId indexed id, IFeePolicy policy, uint24 floor, uint256 era);
    event ProposalCancelled(PoolId indexed id);
    event FloorRaised(PoolId indexed id, uint24 floor);
    event CuratorProposed(PoolId indexed id, address curator, uint40 eta);
    event CuratorChanged(PoolId indexed id, address curator);
    event PolicyFailed(PoolId indexed id, IFeePolicy policy);
    event Marked(PoolId indexed id, uint256 indexed era, int256 markout, uint256 at, bool atMarket);
    event EpochScored(PoolId indexed id, Outcome outcome, int256 markout, uint256 volume, uint8 tier, uint16 streak);
    event TierChanged(PoolId indexed id, uint8 tier, uint24 minFee, uint24 maxFee, uint32 delay);
    event SeatOpened(PoolId indexed id, address curator);
    event SeatClaimed(PoolId indexed id, address indexed from, address indexed to);

    error OnlyViaCreatePool();
    error WrongHook();
    error NotDynamicFee();
    error InvalidRails();
    error InvalidPolicy();
    error InvalidFloor();
    error UnknownPool();
    error NotCurator();
    error NothingQueued();
    error TooEarly(uint40 eta);
    error InsufficientGas();
    error InvalidMandate();
    error SeatNotOpen();

    constructor(IPoolManager _manager) BaseHook(_manager) {}

    function getHookPermissions() public pure override returns (Hooks.Permissions memory p) {
        p.beforeInitialize = true;
        p.beforeSwap = true;
        p.afterSwap = true;
    }

    // -----------------------------------------------------------------------------------------------------------
    // Pool creation
    // -----------------------------------------------------------------------------------------------------------

    /// @notice Create a curated pool. The rails are fixed here and never change. The curator has their full range from
    ///         the start, and the scorecard values buckets at the pool's own price.
    function createPool(
        PoolKey calldata key,
        uint160 sqrtPriceX96,
        Rails calldata rails,
        address curator,
        IFeePolicy policy
    ) external returns (PoolId id) {
        Mandate memory none;
        id = _create(key, sqrtPriceX96, rails, none, curator, policy);
    }

    /// @notice Create a curated pool whose curator earns their authority: they start on probation and move between
    ///         tiers on a market-valued record. See "Earned authority" above.
    function createPoolWithMandate(
        PoolKey calldata key,
        uint160 sqrtPriceX96,
        Rails calldata rails,
        Mandate calldata md,
        address curator,
        IFeePolicy policy
    ) external returns (PoolId id) {
        if (address(md.feed).code.length == 0 || !_validMandate(rails, md)) {
            revert InvalidMandate();
        }
        id = _create(key, sqrtPriceX96, rails, md, curator, policy);
    }

    function _validMandate(Rails calldata r, Mandate calldata m) private pure returns (bool) {
        Tier calldata a = m.probation;
        Tier calldata b = m.established;
        // Each tier sits inside the next: a narrower range and a longer notice. The fallback fits the narrowest.
        return m.epoch >= r.window && m.promoteAfter > 0 && m.maxAge > 0 && r.minFee <= b.minFee && b.minFee <= a.minFee
            && a.minFee <= r.fallbackFee && r.fallbackFee <= a.maxFee && a.maxFee <= b.maxFee && b.maxFee <= r.maxFee
            && a.delay >= b.delay && b.delay >= r.delay && a.delay <= MAX_DELAY;
    }

    function _create(
        PoolKey calldata key,
        uint160 sqrtPriceX96,
        Rails calldata rails,
        Mandate memory md,
        address curator,
        IFeePolicy policy
    ) private returns (PoolId id) {
        if (address(key.hooks) != address(this)) revert WrongHook();
        if (!LPFeeLibrary.isDynamicFee(key.fee)) revert NotDynamicFee();
        if (
            rails.minFee > rails.fallbackFee || rails.fallbackFee > rails.maxFee || rails.maxFee > MAX_FEE
                || rails.delay < MIN_DELAY || rails.delay > MAX_DELAY || rails.window < MIN_WINDOW
                || rails.window > MAX_WINDOW
        ) revert InvalidRails();
        if (address(policy).code.length == 0) revert InvalidPolicy();

        id = key.toId();
        top[id] = Tier(rails.minFee, rails.maxFee, rails.delay);
        Tier memory start = top[id];
        if (address(md.feed) != address(0)) {
            _mandate[id] = md;
            start = md.probation;
            standing[id] = Standing(0, 0, uint40(block.timestamp), false, 0, 0, 0);
        } else {
            standing[id].tier = 2;
        }
        pricing[id] = Pricing(policy, start.minFee, start.minFee, start.maxFee);
        governance[id] = Governance(curator, rails.fallbackFee, start.delay, rails.window);
        _eras[id].push(Era(policy, uint40(block.timestamp), 0, 0, 0));

        // The hook's own initialize skips beforeInitialize (Hooks.noSelfCall), which rejects everyone else.
        poolManager.initialize(key, sqrtPriceX96);
        // The stored fee is never charged (every swap is overridden), but quoters and explorers read it.
        poolManager.updateDynamicLPFee(key, rails.fallbackFee);
        emit PoolCreated(id, curator, policy, rails);
    }

    function _beforeInitialize(address, PoolKey calldata, uint160) internal pure override returns (bytes4) {
        revert OnlyViaCreatePool();
    }

    // -----------------------------------------------------------------------------------------------------------
    // Swaps
    // -----------------------------------------------------------------------------------------------------------

    function _beforeSwap(address, PoolKey calldata key, SwapParams calldata params, bytes calldata)
        internal
        override
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        PoolId id = key.toId();
        Pricing memory p = pricing[id];
        (uint160 sqrtPriceX96, int24 tick,,) = poolManager.getSlot0(id);
        _roll(id, sqrtPriceX96);

        // Without this, a swapper could hand the hook just too little gas for the policy and trade at the fallback.
        if (gasleft() < PolicyCall.GAS * 64 / 63 + 20_000) revert InsufficientGas();
        SwapContext memory ctx = SwapContext({
            tick: tick,
            sqrtPriceX96: sqrtPriceX96,
            liquidity: poolManager.getLiquidity(id),
            zeroForOne: params.zeroForOne,
            amountSpecified: params.amountSpecified,
            timestamp: uint40(block.timestamp)
        });
        bytes32 state = policyState[id];
        (bool ok, uint256 fee, bytes32 next) = PolicyCall.call(p.policy, ctx, state);
        if (!ok) emit PolicyFailed(id, p.policy);
        else if (next != state) policyState[id] = next;
        uint24 charged = PolicyCall.charge(ok, fee, governance[id].fallbackFee, p.floor, p.maxFee);
        return (this.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, charged | LPFeeLibrary.OVERRIDE_FEE_FLAG);
    }

    function _afterSwap(address, PoolKey calldata key, SwapParams calldata, BalanceDelta delta, bytes calldata)
        internal
        override
        returns (bytes4, int128)
    {
        PoolId id = key.toId();
        // The swapper's delta, negated, is what the pool's LPs received (fee included).
        int128 lp0 = -delta.amount0();
        int128 lp1 = -delta.amount1();
        uint128 vol = lp1 < 0 ? uint128(-lp1) : uint128(lp1);
        Bucket storage b = openBucket[id];
        b.lp0 += lp0;
        b.lp1 += lp1;
        b.volume += vol;
        Era storage e = _eras[id][b.era];
        e.swaps += 1;
        e.volume += vol;
        return (this.afterSwap.selector, 0);
    }

    /// @dev Called before a swap and on policy activation. The open bucket is closed once it is a window old (or when
    ///      the era changes); the bucket closed before it is then marked at the current, pre-swap price, so no swap
    ///      can move the price its own bucket is marked at.
    function _roll(PoolId id, uint160 sqrtPriceX96) private {
        Bucket memory open = openBucket[id];
        uint256 era = _eras[id].length - 1;
        if (open.start == 0) {
            openBucket[id] = Bucket(0, 0, uint40(block.timestamp), uint32(era), 0);
            return;
        }
        if (block.timestamp >= uint256(open.start) + governance[id].window || open.era != era) {
            Bucket memory maturing = maturingBucket[id];
            if (maturing.start != 0) _mark(id, maturing, sqrtPriceX96);
            maturingBucket[id] = open;
            openBucket[id] = Bucket(0, 0, uint40(block.timestamp), uint32(era), 0);
        }
        _settle(id);
    }

    /// @dev Value a matured bucket: at the market's price if the pool has a feed and it answers, else at the pool's.
    function _mark(PoolId id, Bucket memory b, uint160 sqrtPriceX96) private {
        IPriceFeed feed = _mandate[id].feed;
        bool atMarket;
        uint256 market;
        if (address(feed) != address(0)) {
            // A starved read would leave the epoch unscored, a way for a curator facing demotion to dodge their record.
            // The 63/64 rule already prevents it (a read starved of its budget leaves the caller too little to finish),
            // and this makes it explicit: too little gas reverts with a named error (EarnedAuthority.t.sol).
            if (gasleft() < OraclePrice.READ_GAS * 64 / 63 + 10_000) revert InsufficientGas();
            Mandate storage m = _mandate[id];
            (atMarket, market) = OraclePrice.read(feed, m.shift, m.maxAge, block.timestamp);
        }
        int256 v = int256(b.lp1) + (atMarket ? OraclePrice.value0(b.lp0, market) : _value0(b.lp0, sqrtPriceX96));
        _eras[id][b.era].markout += v;
        emit Marked(id, b.era, v, block.timestamp, atMarket);
        if (address(feed) != address(0)) {
            Standing storage s = standing[id];
            s.markout += int128(v);
            s.volume += b.volume;
            if (!atMarket) s.unscored = true;
        }
    }

    /// @dev Score the epoch once it has run its length, and move the curator up or down the ladder.
    function _settle(PoolId id) private {
        Mandate storage m = _mandate[id];
        if (address(m.feed) == address(0)) return;
        Standing memory s = standing[id];
        if (block.timestamp < uint256(s.epochStart) + m.epoch) return;

        Outcome outcome = Outcome.Unscored;
        uint8 tier = s.tier;
        uint16 streak = s.streak;
        uint16 strikes = s.strikes;
        if (s.unscored) {
            // The feed failed. Nobody in the pool controls that, so the epoch counts for nothing.
        } else if (s.volume < m.minVolume || s.volume == 0) {
            // Too little flow to judge. Above probation that is a miss: otherwise a curator facing demotion could price
            // flow away and sit on their tier. Authority has to be justified by flow (research/ladder.py, #19).
            if (tier > 0) {
                outcome = Outcome.Missed;
                streak = 0;
                --tier;
                if (tier == 0) ++strikes;
            }
        } else {
            if (int256(s.markout) * 1e6 >= int256(m.targetPpm) * int256(uint256(s.volume))) {
                outcome = Outcome.OnTarget;
                if (++streak >= m.promoteAfter && tier < 2) {
                    ++tier;
                    streak = 0;
                    strikes = 0;
                }
            } else {
                outcome = Outcome.Missed;
                streak = 0;
                if (tier > 0) --tier;
                if (tier == 0) ++strikes;
            }
        }
        emit EpochScored(id, outcome, s.markout, s.volume, tier, streak);
        standing[id] = Standing(tier, streak, uint40(block.timestamp), false, 0, 0, strikes);
        if (tier != s.tier) _applyTier(id, tier, tier < s.tier);
        if (m.seatAfter != 0 && strikes == m.seatAfter && strikes != s.strikes) {
            emit SeatOpened(id, governance[id].curator);
        }
    }

    /// @dev Set the curator's fee range and notice to `tier`'s. Moving down also cancels whatever they have queued.
    function _applyTier(PoolId id, uint8 tier, bool down) private {
        Tier memory t = tier == 0 ? _mandate[id].probation : tier == 1 ? _mandate[id].established : top[id];
        Pricing storage p = pricing[id];
        p.minFee = t.minFee;
        p.maxFee = t.maxFee;
        if (p.floor < t.minFee) p.floor = t.minFee;
        if (p.floor > t.maxFee) p.floor = t.maxFee;
        governance[id].delay = t.delay;
        if (down && proposal[id].eta != 0) {
            delete proposal[id];
            emit ProposalCancelled(id);
        }
        emit TierChanged(id, tier, t.minFee, t.maxFee, t.delay);
    }

    /// @notice Anyone: score a finished epoch without waiting for a swap.
    function settle(PoolKey calldata key) external {
        PoolId id = key.toId();
        if (governance[id].delay == 0) revert UnknownPool();
        _settle(id);
    }

    /// @dev `amount0` of currency0 in currency1 units at `sqrtPriceX96`, signed.
    function _value0(int128 amount0, uint160 sqrtPriceX96) private pure returns (int256) {
        uint256 abs = amount0 < 0 ? uint256(uint128(-amount0)) : uint256(uint128(amount0));
        uint256 v = FullMath.mulDiv(FullMath.mulDiv(abs, sqrtPriceX96, 1 << 96), sqrtPriceX96, 1 << 96);
        return amount0 < 0 ? -int256(v) : int256(v);
    }

    // -----------------------------------------------------------------------------------------------------------
    // Curation
    // -----------------------------------------------------------------------------------------------------------

    /// @notice Curator: queue a new policy and floor. Pass the current policy to change only the floor.
    function propose(PoolKey calldata key, IFeePolicy policy, uint24 floor) external {
        PoolId id = key.toId();
        Governance memory g = _curated(id);
        Pricing memory p = pricing[id];
        if (address(policy).code.length == 0) revert InvalidPolicy();
        if (floor < p.minFee || floor > p.maxFee) revert InvalidFloor();
        uint40 eta = uint40(block.timestamp) + g.delay;
        proposal[id] = Proposal(policy, floor, eta);
        emit PolicyProposed(id, policy, floor, eta);
    }

    /// @notice Anyone: apply a queued proposal once its timelock has passed. Starts a new scorecard era.
    function activate(PoolKey calldata key) external {
        PoolId id = key.toId();
        Proposal memory q = proposal[id];
        if (q.eta == 0) revert NothingQueued();
        if (block.timestamp < q.eta) revert TooEarly(q.eta);
        delete proposal[id];

        (uint160 sqrtPriceX96,,,) = poolManager.getSlot0(id);
        Pricing storage p = pricing[id];
        if (p.policy != q.policy) delete policyState[id]; // a new policy starts from a clean memory
        p.policy = q.policy;
        // The range may have narrowed since this was queued (a demotion cancels it, but a promotion does not).
        p.floor = q.floor < p.minFee ? p.minFee : q.floor > p.maxFee ? p.maxFee : q.floor;
        _eras[id].push(Era(q.policy, uint40(block.timestamp), 0, 0, 0));
        _roll(id, sqrtPriceX96); // close the old era's open bucket so its flows stay on its record
        emit PolicyActivated(id, q.policy, q.floor, _eras[id].length - 1);
    }

    /// @notice Curator: withdraw a queued proposal.
    function cancel(PoolKey calldata key) external {
        PoolId id = key.toId();
        _curated(id);
        if (proposal[id].eta == 0) revert NothingQueued();
        delete proposal[id];
        emit ProposalCancelled(id);
    }

    /// @notice Curator: raise the fee floor immediately. It protects LPs, so it does not wait; lowering it does.
    function raiseFloor(PoolKey calldata key, uint24 floor) external {
        PoolId id = key.toId();
        _curated(id);
        Pricing storage p = pricing[id];
        if (floor <= p.floor || floor > p.maxFee) revert InvalidFloor();
        p.floor = floor;
        if (proposal[id].eta != 0) {
            delete proposal[id];
            emit ProposalCancelled(id);
        }
        emit FloorRaised(id, floor);
    }

    /// @notice Curator: queue a new curator. `address(0)` freezes the pool's pricing permanently.
    function proposeCurator(PoolKey calldata key, address next) external {
        PoolId id = key.toId();
        Governance memory g = _curated(id);
        uint40 eta = uint40(block.timestamp) + g.delay;
        curatorProposal[id] = CuratorProposal(next, eta);
        emit CuratorProposed(id, next, eta);
    }

    /// @notice Anyone: install a queued curator once its timelock has passed.
    function activateCurator(PoolKey calldata key) external {
        PoolId id = key.toId();
        CuratorProposal memory q = curatorProposal[id];
        if (q.eta == 0) revert NothingQueued();
        if (block.timestamp < q.eta) revert TooEarly(q.eta);
        delete curatorProposal[id];
        governance[id].curator = q.curator;
        emit CuratorChanged(id, q.curator);
        // Authority belongs to the curator who earned it. Their successor starts on probation.
        if (address(_mandate[id].feed) != address(0)) {
            uint8 was = standing[id].tier;
            standing[id] = Standing(0, 0, uint40(block.timestamp), false, 0, 0, 0);
            if (was != 0) _applyTier(id, 0, true);
        }
    }

    /// @notice Whether the curator has failed enough to lose the seat: on probation with `seatAfter` strikes.
    function seatOpen(PoolId id) public view returns (bool) {
        uint16 after_ = _mandate[id].seatAfter;
        Standing memory s = standing[id];
        address cur = governance[id].curator;
        return after_ != 0 && s.tier == 0 && s.strikes >= after_ && cur != address(0);
    }

    /// @notice Anyone: take an open curator seat. The new curator starts where every curator starts, on probation, with
    ///         nothing scheduled. No admin and no vote: the record opened the seat. A pool whose curator renounced stays
    ///         frozen. The failing curator may claim it back from another wallet, but only into a fresh probation.
    function claimSeat(PoolKey calldata key) external {
        PoolId id = key.toId();
        if (!seatOpen(id)) revert SeatNotOpen();
        Governance storage g = governance[id];
        address from = g.curator;
        if (msg.sender == from) revert SeatNotOpen();
        g.curator = msg.sender;
        if (proposal[id].eta != 0) {
            delete proposal[id];
            emit ProposalCancelled(id);
        }
        delete curatorProposal[id];
        standing[id] = Standing(0, 0, uint40(block.timestamp), false, 0, 0, 0);
        emit SeatClaimed(id, from, msg.sender);
        emit CuratorChanged(id, msg.sender);
    }

    function _curated(PoolId id) private view returns (Governance memory g) {
        g = governance[id];
        if (g.delay == 0) revert UnknownPool();
        if (g.curator == address(0) || msg.sender != g.curator) revert NotCurator();
    }

    // -----------------------------------------------------------------------------------------------------------
    // Views
    // -----------------------------------------------------------------------------------------------------------

    /// @notice The fee a swap would pay right now. Uses the live policy state, and the policy exactly as a swap would.
    function quote(PoolKey calldata key, bool zeroForOne, int256 amountSpecified) external view returns (uint24) {
        PoolId id = key.toId();
        Pricing memory p = pricing[id];
        if (address(p.policy) == address(0)) revert UnknownPool();
        (uint160 sqrtPriceX96, int24 tick,,) = poolManager.getSlot0(id);
        SwapContext memory ctx = SwapContext(
            tick, sqrtPriceX96, poolManager.getLiquidity(id), zeroForOne, amountSpecified, uint40(block.timestamp)
        );
        (bool ok, uint256 fee,) = PolicyCall.call(p.policy, ctx, policyState[id]);
        return PolicyCall.charge(ok, fee, governance[id].fallbackFee, p.floor, p.maxFee);
    }

    function eras(PoolId id) external view returns (Era[] memory) {
        return _eras[id];
    }

    function eraCount(PoolId id) external view returns (uint256) {
        return _eras[id].length;
    }

    function mandate(PoolId id) external view returns (Mandate memory) {
        return _mandate[id];
    }
}
