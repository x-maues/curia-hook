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
import {PolicyCall} from "./libraries/PolicyCall.sol";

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
/// one closes (at least another `window` later) it is valued at the pool's price at that moment: LP flows marked at a
/// later price, the same "markout" a market maker uses. A negative markout means LPs traded with someone who knew
/// more. Results accrue per policy era, so each policy's record is kept separately and cannot be rewritten.
contract CuriaHook is BaseHook {
    using StateLibrary for IPoolManager;

    uint24 public constant MAX_FEE = 100_000; // 10%
    uint32 public constant MIN_DELAY = 5 minutes;
    uint32 public constant MAX_DELAY = 30 days;
    uint32 public constant MIN_WINDOW = 1 minutes;
    uint32 public constant MAX_WINDOW = 1 days;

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

    event PoolCreated(PoolId indexed id, address indexed curator, IFeePolicy policy, Rails rails);
    event PolicyProposed(PoolId indexed id, IFeePolicy policy, uint24 floor, uint40 eta);
    event PolicyActivated(PoolId indexed id, IFeePolicy policy, uint24 floor, uint256 era);
    event ProposalCancelled(PoolId indexed id);
    event FloorRaised(PoolId indexed id, uint24 floor);
    event CuratorProposed(PoolId indexed id, address curator, uint40 eta);
    event CuratorChanged(PoolId indexed id, address curator);
    event PolicyFailed(PoolId indexed id, IFeePolicy policy);
    event Marked(PoolId indexed id, uint256 indexed era, int256 markout, uint256 at);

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

    constructor(IPoolManager _manager) BaseHook(_manager) {}

    function getHookPermissions() public pure override returns (Hooks.Permissions memory p) {
        p.beforeInitialize = true;
        p.beforeSwap = true;
        p.afterSwap = true;
    }

    // -----------------------------------------------------------------------------------------------------------
    // Pool creation
    // -----------------------------------------------------------------------------------------------------------

    /// @notice Create a curated pool. The rails are fixed here and never change.
    function createPool(
        PoolKey calldata key,
        uint160 sqrtPriceX96,
        Rails calldata rails,
        address curator,
        IFeePolicy policy
    ) external returns (PoolId id) {
        if (address(key.hooks) != address(this)) revert WrongHook();
        if (!LPFeeLibrary.isDynamicFee(key.fee)) revert NotDynamicFee();
        if (
            rails.minFee > rails.fallbackFee || rails.fallbackFee > rails.maxFee || rails.maxFee > MAX_FEE
                || rails.delay < MIN_DELAY || rails.delay > MAX_DELAY || rails.window < MIN_WINDOW
                || rails.window > MAX_WINDOW
        ) revert InvalidRails();
        if (address(policy).code.length == 0) revert InvalidPolicy();

        id = key.toId();
        pricing[id] = Pricing(policy, rails.minFee, rails.minFee, rails.maxFee);
        governance[id] = Governance(curator, rails.fallbackFee, rails.delay, rails.window);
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
        Bucket storage b = openBucket[id];
        b.lp0 += lp0;
        b.lp1 += lp1;
        Era storage e = _eras[id][b.era];
        e.swaps += 1;
        e.volume += lp1 < 0 ? uint256(uint128(-lp1)) : uint256(uint128(lp1));
        return (this.afterSwap.selector, 0);
    }

    /// @dev Called before a swap and on policy activation. The open bucket is closed once it is a window old (or when
    ///      the era changes); the bucket closed before it is then marked at the current, pre-swap price, so no swap
    ///      can move the price its own bucket is marked at.
    function _roll(PoolId id, uint160 sqrtPriceX96) private {
        Bucket memory open = openBucket[id];
        uint256 era = _eras[id].length - 1;
        if (open.start == 0) {
            openBucket[id] = Bucket(0, 0, uint40(block.timestamp), uint32(era));
            return;
        }
        if (block.timestamp < uint256(open.start) + governance[id].window && open.era == era) return;

        Bucket memory maturing = maturingBucket[id];
        if (maturing.start != 0) {
            int256 m = int256(maturing.lp1) + _value0(maturing.lp0, sqrtPriceX96);
            _eras[id][maturing.era].markout += m;
            emit Marked(id, maturing.era, m, block.timestamp);
        }
        maturingBucket[id] = open;
        openBucket[id] = Bucket(0, 0, uint40(block.timestamp), uint32(era));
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
        p.floor = q.floor;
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
}
