# Curia

**Curate the fee. Not the funds.**

A non-custodial active-management layer for Uniswap v4. A pool's creator delegates its pricing to an independent
curator. The creator's limits are permanent, every change waits out a notice period, the hook has no permission to move
a token, and **if the curator's pricing costs LPs money, their authority shrinks automatically.**

**Curated liquidity has two halves: _where_ liquidity sits, and _what it charges_.** Vaults and position managers curate
the first. Curia curates the second, and the two stack: any curated vault can provide liquidity to a Curia pool.

Think of a pool owner hiring a professional to manage the price of access to their liquidity. The professional makes
the decisions. They cannot touch the money, they cannot break the owner's rules, and if their decisions hurt LPs, they
lose room to make them. Performance does not just get recorded. It changes permissions.

![Curia overview](docs/img/overview.jpg)

### In thirty seconds

- **The problem.** On a year of Uniswap v4 ETH/USDC, LPs lost $619k to better-informed flow. One flat fee charges an
  arbitrageur closing a stale price the same as a retail trade.
- **A fix that survives competition.** Charging swaps that close the gap between the pool and the market a share of
  that gap beat a flat fee by $245k a year (40% of the loss), out of sample, **even with a cheaper pool next door**.
  Momentum and size premiums, the usual answers, did not (research findings #16, #17, #18). **Why half the gap, not
  all of it:** charging the whole mispricing stops arbitrage, so the pool stays stale and every trader exploits it. We
  measured that too, excluded it, and the contract refuses a 100% share. Half leaves the arbitrageur enough to fix the
  price and gives LPs the rest.
- **The hook makes delegating it safe.** Any contract with one function can be the pool's policy. The curator schedules
  it; LPs see it coming and see a replay of what it would have charged; the hook holds it to the limits on every swap. A
  broken policy costs a swap the fallback fee, never the swap.
- **Authority is earned.** A curator whose LPs keep losing money is moved to a narrower range, their queued changes are
  cancelled, and their notice period gets longer. One whose LPs don't lose climbs to the creator's full rails. A new
  curator starts at the bottom.

Most of active liquidity management needs custody: moving ranges, rebalancing, allocating deposits. Pricing does not.
It is the one part of managing a pool that can be handed to someone else without handing them the liquidity. Morpho
separated *who holds the money* from *who sets the risk parameters*; Curia does the same for the LP fee, and makes how
much a curator may set depend on how they have done.

| | |
|---|---|
| Hook, Unichain Sepolia | [`0x4742898c44eb88Ad2A832E823352124691B060C0`](https://sepolia.uniscan.xyz/address/0x4742898c44eb88Ad2A832E823352124691B060C0) |
| Live pool | WETH/USDC, scored against Chainlink ETH/USD; the curator has been promoted and demoted on-chain |
| Tests | 103 offline (including 5 stateful invariants, a ladder fuzz and 1,000 Python-parity vectors); 8 attacks against the live deployment on a fork |
| Research | 20 premises tested on real chain data, including the ones that failed: [`research/FINDINGS.md`](research/FINDINGS.md) |
| App | `cd frontend && npm install && npm run dev` |

## Three approaches to active liquidity management

UHI11 entries manage different things. Curia is not a better version of the others; it manages something else.

| Approach | What is managed | What keeps the manager accountable |
|---|---|---|
| Curated LP vaults (Syndicate, and most entries in this theme) | A shared liquidity position | The manager's own capital in the vault |
| Curator scoreboards (Ukiyo) | The evaluation of strategies | Measured outcomes, published |
| **Curia** | **The pool's pricing policy** | **Permanent limits, a notice period, and authority that shrinks on-chain when LPs lose** |

Curia does not claim to have invented dynamic fees (Uniswap Labs' VolatilePair prices directionally), oracle-referenced
fees, or curator scoring. Its contribution is the combination: an enforceable model for delegating pricing without
custody, with consequences the hook applies by itself.

**"Why wouldn't I write my own dynamic-fee hook?"** You can. Then you also build and audit the permission boundaries,
policy-failure handling, change delays, the record and curator accountability. Curia is that, as reusable
infrastructure, so a pool can take a curator without giving anyone its liquidity.

## The problem, measured

A year of Uniswap v4 ETH/USDC 0.05% on Ethereum: 633,141 swaps, $1.39B. Every swap is marked from the LPs' side.

| Flow | LP result per $10k |
|---|---|
| Closes a gap of more than 0.20% to Binance | **−68.89** (8.8% of volume) |
| Continues the last block's move | −9.28 |
| Small trades | +0.59 |
| Reverses the last block's move | +1.27 |
| Widens the gap to Binance | positive |

([`research/oracle_gap.py`](research/oracle_gap.py), [`research/toxicity.py`](research/toxicity.py))

The loss is concentrated, and it can be identified at swap time: a trade that moves the pool toward the outside price is
taking a mispricing that exists only in this pool. Uniswap Labs' own VolatilePair hook prices flow two-sidedly. Over 48
days its LPs lost 1.19 per $10k against 13.57 in the vanilla pool, with 44% more volume
([`research/vp_compare.py`](research/vp_compare.py)). So the lever works. But VolatilePair and StablePair are Labs-only
pools behind a governance proxy. Anyone else who wants a managed fee has to write and audit a hook, or trust someone
with an upgradeable one.

## Which pricing survives competition

The hard test for any fee policy is the cheaper pool next door: ordinary flow charged more simply routes there. Our
backtests model that explicitly (model B: an arbitrage whose edge no longer clears the fee is dropped; ordinary flow
charged more than 0.05% leaves).

| Policy | Model B (a cheaper twin next door) | Finding |
|---|---|---|
| One-sided momentum surcharge | loses $38k to $91k a year | #6 |
| Two-sided momentum (`MomentumPolicy`) | no setting beats flat | #16 |
| Size premium | no setting beats flat | #17 |
| **Oracle gap (`OracleGapPolicy`)** | **+$245k a year**, out of sample in both halves of the year, with every oracle tested; placebo ≈ $0 | **#18** |

What the number is: the LPs' simulated result (every swap's LP flows marked an hour later, plus LP fees) under the
policy, minus the same under a flat 0.05%, on the year's real swaps. Flow reacts to the fee at first order, as described
above; nothing else changes. A swap closes the gap when it pushes the pool's price toward the oracle's (a buy when the
market is above the pool, a sell when it is below). With a simulated Chainlink-style push feed (0.5% deviation, 1 h
heartbeat), so a lagging feed is part of the test, half the gap beyond 0.40%, capped at +1%: **+$245k a year, 40% of
the LPs' loss**, charging 3.8% of swaps more than the base. Of
that, $133k is extra fees from arbitrage that still traded, the part the model cannot flatter. $78k is arbitrage that
no longer pays and is dropped, the part a first-order model overstates. `OracleGapParityTest` checks the contract against
the Python that priced the backtest on 1,000 vectors.

Momentum and size premiums still pay where the pool *is* the venue (model A: +$13k to +$1.9M a year for size premiums;
about 80% of long-tail launch losses for momentum). That covers long-tail pairs, a token's main pool, and a pair's main
pool on a new chain, the pools that mostly belong to issuers, DAOs and protocols with their own liquidity in them.

### Why not just set the fee yourself?

Most curators will be the pool's own LP, and they do set it themselves. What they don't have is a way to do it without
writing, auditing and maintaining a hook, and without asking every other LP to trust an upgradeable contract. Curia
separates the two. The owner writes or picks a policy. The LPs, holders and arbitrageurs dealing with the pool can check
the limits, see every change before it applies, and read the record. A Uniswap pool's fee tier is fixed for life; a hook
with an admin key can do anything. Curia sits between them.

## How it works

```
creator    ──(once)──────────▶ rails: fee range, fallback fee, notice, scorecard window.  Never change.
                               mandate (optional): Chainlink feed, epoch, target, and two narrower tiers inside the rails
curator    ──(with notice)───▶ policy: any contract with getFee(SwapContext, bytes32) → (fee, bytes32)
anyone     ──────────────────▶ executes a due change; scores a finished epoch
every swap ──────────────────▶ hook calls the policy (50k gas, staticcall, 64 bytes back), clamps it, charges it, books the flows
every epoch ─────────────────▶ the record moves the curator up or down the ladder
```

- **Pool creation.** `createPool` or `createPoolWithMandate` is the only way in. The hook's own `initialize` call skips
  `beforeInitialize` (`Hooks.noSelfCall`), and `beforeInitialize` reverts for everyone else, so no pool gets this hook
  without rails.
- **Pricing.** `beforeSwap` builds a `SwapContext` (tick, price, liquidity, direction, amount, timestamp) and calls the
  policy with the pool's 32-byte state word, which the hook stores between swaps. The hook clamps the answer to the
  curator's current `[floor, maxFee]` and returns it with `OVERRIDE_FEE_FLAG`. If the policy reverts, runs out of gas,
  returns too little or returns something that isn't a `uint24`, the swap pays the creator's fallback fee and goes
  through.
- **Curation.** A curator `propose`s a policy and floor. It waits out the notice period, then anyone can `activate` it,
  so every LP can see it coming and leave first. **`raiseFloor` is instant**: a one-way emergency control, bounded by
  the curator's range. It is not free (a higher minimum fee drives ordinary flow away), but it can only make swaps
  dearer, never cheaper, and it cancels anything queued, so an emergency can't be undone by a change scheduled before it. Curator handoffs wait
  out the notice too; handing to `address(0)` freezes the pool's pricing.
- **Scorecard.** `afterSwap` adds the LPs' side of every swap (the swapper's deltas, negated) to a time bucket. A
  bucket closes once it is a window old, and when the next one closes the first is marked: `lp1 + lp0 · P`, in currency1,
  the markout a market maker would run. With a mandate, `P` is Chainlink's price, so no trade in the pool can move its
  own mark. Without one, it is the pool's price before the marking swap. Results accrue per policy era.
- **Earned authority.** With a mandate, the curator starts on **probation**: a fee range and notice the creator set
  inside the rails. Every `epoch` the hook compares the LPs' Chainlink-valued markout with a target, as a share of
  volume. `promoteAfter` on-target epochs in a row move the curator up to **established**, then to the **creator's
  rails**. One miss moves them down a tier, cancels anything they have queued and pulls the floor into the narrower
  range. An epoch in which the feed failed counts for nothing. One with too little flow counts for nothing on probation
  and as a miss above it, so a curator cannot hold a tier by pricing flow away. A new curator starts on probation.
- **The seat itself can be lost.** Each losing epoch that ends on probation is a strike; climbing out of probation clears
  them. After `seatAfter` strikes (the creator's choice; 0 means never) the seat opens and **anyone** can `claimSeat`,
  starting on probation with nothing scheduled. No admin, no vote: the record opens the seat. A renounced (frozen) pool
  never opens. The full lifecycle the hook enforces: appoint, earn room, lose room, lose the seat, anyone takes over.
  **What the ladder is and isn't:** it is bounded authority that shrinks when LPs lose money. It is not a measure of
  skill. An epoch's result depends on the market as much as on the curator, a curator who is the only LP can pad it,
  and our replay shows it barely separates a good policy from a plain 0.05% fee (#19). What it guarantees is narrower
  and enforceable: a curator whose LPs keep losing ends up with a narrower range and a longer notice, automatically,
  and nobody ever exceeds the creator's rails.
- **Backtests.** `PolicyLens.replay` runs any policy over a list of swap contexts through `PolicyCall`, the library the
  hook itself uses, via `eth_call`. During the notice period, LPs can see what the candidate would have charged on the
  pool's real recent flow, run by its deployed bytecode through the hook's own call path.

### Policies included

| Policy | What it does |
|---|---|
| `OracleGapPolicy` | Reads a Chainlink feed. Past a dead zone, a swap that closes the gap between the pool and the market pays a share of it, capped; a swap that widens it, or trades with no gap, pays the base fee. If the feed is stale, from the future, non-positive, reverts or answers short, every swap pays the base fee. The read is capped at 30k gas, so a hostile feed cannot exhaust the policy's budget. Stateless. |
| `MomentumPolicy` | A base fee. Flow continuing the recent move pays a premium per tick of momentum, capped; flow reversing it gets a capped discount. Momentum is measured against an anchor tick that decays with a half-life *in seconds*, so splitting an order inside a second does not lower what it pays. |
| `PegPolicy` | For pegged pairs. Past a deadband, swaps pushing away from the peg pay a surcharge that grows with distance; swaps toward it pay the base. Stateless. |
| `StaticFeePolicy` | One fee: what a vanilla pool charges, and the baseline. |

`research/policy.py` and `research/oracle_gap.py` are line-for-line Python mirrors of `MomentumPolicy` and
`OracleGapPolicy`; parity tests check each against the contract (960 and 1,000 vectors).

## Why it is safe to hand someone the fee

The hook's permission bits are `beforeInitialize | beforeSwap | afterSwap`, with no return-delta flag. Those bits are
part of its address, so no curator, policy or upgrade can make it take a token, change a swap's amounts, or stand between
an LP and their liquidity. The worst a curator can do is charge the top of their current range after a public notice.

| Adversary | Attempt | Result | Test |
|---|---|---|---|
| Curator | Raise fees to farm LPs' exits | Capped by the current range; visible for the full notice | `test_Activate_WaitsForTheTimelock_ThenAnyoneCanRunIt`, `test_Fee_IsHeldBetweenTheFloorAndTheCap` |
| Curator | Lower the floor, or undo an emergency raise | Lowering waits; `raiseFloor` cancels the queue | `test_LoweringTheFloor_WaitsForTheTimelock`, `test_RaiseFloor_CancelsAQueuedLoosening` |
| Curator | Queue a change, then keep it through a demotion | A demotion cancels it | `test_MissedEpoch_Demotes_AndCancelsWhatWasQueued` |
| Curator | Raise the floor high, then get demoted | The floor is pulled into the narrower range; swaps pay that | `test_Demotion_PullsTheFloorIntoTheNarrowerRange` |
| Curator | Facing a miss, price flow away so the epoch is too thin to score | Above probation a thin epoch is a miss | `test_PricingFlowAway_DoesNotHoldATier`, `test_IdleEpoch_AboveProbation_IsAMiss` |
| Curator | Hand the role to a fresh address and keep the tier | The new curator starts on probation | `test_NewCurator_StartsOnProbation` |
| Curator | Keep failing and hold the seat anyway | After `seatAfter` strikes on probation anyone can take it; a lucky period between losses doesn't save it | `test_Seat_OpensAfterStrikesOnProbation_AndAnyoneCanClaimIt`, `test_Seat_AGoodPeriodBetweenLossesDoesNotClearStrikes` |
| Curator | Reclaim their own open seat to reset the strikes | Rejected from the same wallet; from another wallet it only buys a fresh probation | `test_Seat_TheFailingCuratorCannotReclaimItWithTheSameWallet` |
| Anyone | Grab a seat that isn't open, or a frozen pool's | Rejected | `test_Seat_CannotBeClaimedWhileTheCuratorIsFine`, `test_Seat_AFrozenPoolNeverOpens`, `test_Seat_NeverOpensWhereTheCreatorChoseNever` |
| Anyone | Move the pool's price just before a bucket is marked | The mark is Chainlink's price, not the pool's | `test_BucketsAreMarkedAtTheMarket_NotThePool` |
| Swapper | Starve the oracle read so the epoch is unscored | Never marks off-market, on a swap or an `activate` | `test_StarvingTheOracleRead_NeverMarksOffMarket_Swap`, `_Activate` |
| Creator | A ladder that does not nest, or a fallback outside probation | `createPoolWithMandate` reverts | `test_CreatePoolWithMandate_RejectsALadderThatDoesNotNest` |
| Policy | Revert, burn gas, return-bomb, return short, return an oversize fee, write state, re-enter | Fallback fee; the swap succeeds | `test_RevertingPolicy_ChargesTheFallback`, `test_GasBurningPolicy_ChargesTheFallback`, `test_ReturnBomb_IsIgnored`, `test_ShortReturn_ChargesTheFallback`, `test_FeeThatIsNotAUint24_ChargesTheFallback`, `test_PolicyThatTriesToWrite_ChargesTheFallback`, `test_PolicyCannotReenterTheHook` |
| Policy | Block LPs from leaving | Liquidity changes never call the policy | `test_LPs_CanAlwaysLeave_EvenWithABrokenPolicy` |
| Feed | Go stale, revert, answer nonsense or burn gas | The gap policy charges its base fee; the pool keeps trading | `test_DeadFeed_ThePoolKeepsTrading`, `test_GasBurningFeed_StillAnswersInsideTheHooksBudget` |
| Swapper | Forward just too little gas, so the policy fails and the swap pays the fallback | The hook reverts `InsufficientGas` instead, across a gas sweep. (A policy that fails *with* its full 50k budget is a broken policy: that swap pays the fallback and goes through.) | `test_StarvingGas_NeverBuysTheFallbackFee` |
| Curator | Raise the floor, then rely on a failing policy to charge the lower fallback | The fallback is held to the floor too | `test_FailingPolicy_UnderARaisedFloor_PaysTheFloor` |
| Anyone | Initialize a pool with this hook directly, without rails | Reverts | `test_DirectInitialize_IsRejected` |

`testFuzz_TheLadderNeverLeavesTheRails` drives random sequences of good and bad epochs, with the curator pushing the
floor to the top of whatever they hold, and checks after every epoch that the range and notice are exactly the tier's,
the floor is inside the range, nothing is outside the creator's rails, and a promotion followed exactly `promoteAfter`
on-target epochs.

A note on the oracle-read gas guard: removing it leaves both starvation tests passing. A read can only fail for lack of
gas when the hook forwards less than its 30k budget, and the 63/64 rule then leaves the hook too little to finish the
swap. The guard turns that case into a named error; the protection does not depend on it.

`test/LiveAttacks.t.sol` runs the attacks against the **deployed** hook and pool on a fork of Unichain Sepolia: the
address-encoded permissions, a stranger curating, the curator skipping the notice or leaving their range, a gas-burning
policy, a failing policy under a raised floor, a gas sweep by a starving swapper (84 limits rejected, 28 paid the
policy's 0.40%, none paid the fallback), and the live curator on probation with buckets marked at the real Chainlink
feed. It is skipped unless `UNICHAIN_SEPOLIA_RPC` is set.

`test/CuriaInvariant.t.sol` runs a stateful campaign: a curator keeps proposing well-behaved and hostile policies,
swappers and an arbitrageur trade, LPs come and go, time passes. Five invariants hold over 64 × 60 calls (256 × 120 in
the `ci` profile): every swap paid a fee inside the rails; nothing activated before its notice ran out; no LP was ever
blocked from removing liquidity; the floor stayed inside the rails; the scorecard's volume and swap counts match an
independent count, era by era.

## Evidence

- **Gap pricing survives competition** (finding #18; see the table above).
- **The ladder puts harmful curators on short rails** (finding #19, [`research/ladder.py`](research/ladder.py)). The
  hook's tier rules replayed swap by swap over the same year, with each curator's fee clipped to their tier and flow
  reacting under model B. With 4-hour epochs and a target of −2 bp of volume:

  | Curator's policy | LP result, no ladder | Time on probation | Time on the creator's rails |
  |---|---|---|---|
  | Oracle gap | −$42k | 14% | 63% |
  | Flat 0.05% | −$323k | 15% | 62% |
  | Flat 0.01% | −$881k | 30% | 36% |
  | Flat 0.30% (ordinary flow leaves; arbitrage stays) | −$1.16M | 89% | 0.3% |

  The order holds in all 18 settings tried. Probation's minimum saves LPs $285k from the 0.01% curator.
- **The scorecard tells informed flow from noise.** An arbitrageur following an outside price leaves LPs a negative
  markout; balanced two-way flow leaves a positive one (`test_InformedFlow_ScoresNegative_NoiseScoresPositive`). The
  markout matches a hand computation exactly (`test_Markout_IsTheBucketsFlowsAtTheLaterPrice`).
- **The oracle-gap policy works on a live pool.** A closing swap pays the share and an ordinary one pays the base
  (`test_ClosingSwapPaysTheShare_OrdinarySwapPaysBase`); a dead feed leaves the pool trading at the base fee
  (`test_DeadFeed_ThePoolKeepsTrading`).
- **The backtest is exact.** Replaying the swaps a policy priced through `PolicyLens` gives the same fees, swap for
  swap, and the same final state (`test_Lens_ReplaysExactlyWhatTheHookCharged`).
- **Gas.** With Momentum as the policy, a steady-state swap costs 50,657 gas more than in a hookless pool
  (`test_GasOverhead`). A swap that marks a bucket in a mandate pool also reads the feed: 15,642 gas for the live
  Chainlink proxy, measured on a fork.

### Live on Unichain Sepolia

`script/Deploy.s.sol` deployed against the real v4 PoolManager and PositionManager and the real Chainlink ETH/USD feed,
and opened a WETH/USDC pool at the live price with a mandate: probation 0.20–0.40% with 15 minutes' notice, established
0.10–0.70% with 10, the creator's rails 0.01–1.00% with 5; 5-minute epochs and 1-minute scoring windows, so a climb can
be watched live; LPs must not lose money over an epoch; two in a row to climb. These are demo settings, chosen by the
creator: a production pool would use epochs of hours or days. The feed's freshness limit is 12 hours, because the
Unichain Sepolia ETH/USD feed updates only when the price moves (over 201 hours it went quiet for more than an hour 59
times, for up to 10.2 hours); `FEED_MAX_AGE` defaults to 1 hour, Chainlink's mainnet heartbeat. The deployer, as curator, is on probation. `OracleGapPolicy` is deployed and ready to schedule;
on probation its premium is capped at 0.40%, and the app shows what it would charge once the curator earns the rails.

A first deployment, without a mandate, ran two policy eras on-chain (`StaticFeePolicy`, then `MomentumPolicy`, whose
run of buys paid 0.30%, 0.49%, 0.67%, 0.85%, then 1.00% as the rail clamped it). Its addresses are kept in
[`deployments/1301-v1.json`](deployments/1301-v1.json). A second, with a 1-hour feed limit that this testnet feed could
not meet, is in [`deployments/1301-v2.json`](deployments/1301-v2.json), and the one before the contestable seat in [`deployments/1301-v3.json`](deployments/1301-v3.json). The current ones are in
[`deployments/1301.json`](deployments/1301.json).

## What this does not prove

The research also turned up results that cut the other way. All are on record in
[`research/FINDINGS.md`](research/FINDINGS.md).

- **The ladder is a guard, not a skill ranking** (#19). It keeps curators who hurt LPs on short rails, but it barely
  tells the oracle-gap policy from a flat 0.05% (63% vs 62% of the time on the rails): the gap policy's gain comes in a
  few volatile hours, and epoch-to-epoch noise is much larger. It also costs a good curator about $50k a year while they
  climb, because probation caps the premium. And clipping can backfire: the 0.30% curator does worse clipped to 0.15%,
  because ordinary flow leaves either way and the arbitrage that stays pays less.
- **The backtests are first-order.** A dropped arbitrage would really be a smaller one, and a pool left off-market loses
  other flow; settings that charge the whole gap are excluded for that reason. One pair, one year; the push feeds are
  simulated from one exchange. Directional fees against an oracle have been proposed before. What is new here is the
  evidence on a year of real flow under competition, and a hook that lets anyone run one under bounded trust.
- **Momentum and size premiums lose under competition** (#6, #16, #17). `MomentumPolicy` ships for pools that are the
  venue; the "37% less loss" in `test_Momentum_ScoresBetterUnderInformedFlow_AndOrdinaryTradesPayTheBase` is a
  single-venue test, the optimistic case.
- **Third-party dynamic-fee hooks have no demonstrated demand yet** (#13): about $10M a week on Ethereum, against $374M
  for StablePair. Curia's bet is that what was missing is bounded trust and a verifiable record, not the pricing logic.
  That bet is not proven here.

## Known limitations

- **A curator who is the only LP can pad their own record** by trading with themselves at a fee. It never takes them
  past the creator's rails, which is the point of having them. With other LPs in the pool, wash trades pay those LPs.
- **The ladder depends on the feed.** While it is stale or failing, epochs count for nothing: the curator neither climbs
  nor falls. The gap policy falls back to its base fee.
- **Epochs are attributed when buckets are marked**, a couple of windows after the trades, so the last minutes of an
  epoch count toward the next one.
- **Pool-key squatting.** The first caller of `createPool` for a key sets its rails and curator, so someone can take the
  obvious WETH/USDC key first. LPs see the curator, rails and mandate before depositing, and a different `tickSpacing`
  gives a fresh key.
- **The markout includes the protocol fee** when one is switched on, because it is computed from swap deltas.
- **Pools without a mandate mark at their own price.** That is enough to compare policies on the same pool, and someone
  who manipulates the price at the moment of marking pays for the manipulation.
- **The record measures the pool, not any one LP's return.** It says nothing about individual positions' ranges or entry
  times. Eras face whatever market they get; compare markout per unit of volume across comparable periods.
- **Oracle policies cannot be replayed against history.** `PolicyLens` replays past swaps with their own timestamps,
  and the feed only answers with its latest round, which is newer, so `OracleGapPolicy` treats it as unusable and the
  replay shows its base fee. The app says so beside the replay; the research backtest (#18) is the historical test.
- **A policy gets 50k gas**, and a feed read 30k. Anything that needs more fails safe. That is the point of the caps.
- **Testnet pool.** The demo pool is deliberately tiny, and nobody arbitrages a testnet, so `LiveDemo`'s `arb` step plays
  that role by swapping back to the Chainlink price.

## The app

Three pages, all reading the live deployment.

- **Overview.** What Curia is, a running simulation of a policy pricing swaps, the live pool's numbers, a ticker of its
  real swaps, and a playground.
- **App.** The curator's **earned authority**: the ladder with the current rung, the epoch being scored with its
  Chainlink-valued markout and a countdown, the streak, and every scored epoch. Below it, every swap's fee charted by
  policy period; a side-by-side replay of any candidate policy on the pool's recent swaps; the LP markout record; a swap
  panel quoting through Uniswap's v4 Quoter (so the quote includes the live policy fee); curator controls.
- **Policies.** The oracle-gap policy against the live Chainlink price, with a playground that shows the premium being
  clipped by the curator's current range; Momentum's live state; the library with parameters read from the contracts;
  and what it takes to write a policy.

![Earned authority on the live pool: the ladder, the epoch being scored, the streak](docs/img/authority.jpg)

![The oracle-gap policy against the live Chainlink price, capped by the curator's current range](docs/img/gap.jpg)

## Run it

```bash
forge test                                          # 103 tests, offline
UNICHAIN_SEPOLIA_RPC=https://sepolia.unichain.org \
  forge test --match-contract LiveAttacks -vv       # 8 attacks, against the live deployment on a fork
FOUNDRY_PROFILE=ci forge test                       # deeper fuzz and invariant campaign
forge test --match-path test/EarnedAuthority.t.sol  # the ladder
forge test --match-path test/Economics.t.sol -vv    # the policy comparison and gas numbers

# Unichain Sepolia; pass your key through your own wallet config, never commit it
forge script script/Deploy.s.sol --rpc-url $RPC --broadcast
STEP=trade forge script script/LiveDemo.s.sol --rpc-url $RPC --broadcast   # also: trend, arb, propose, activate

cd research && python3 oracle_gap.py && python3 ladder.py   # findings #18 and #19 (data scripts fetch what they need)
cd frontend && npm install && npm run dev
```

## Layout

```
src/CuriaHook.sol                 the hook: creation, pricing, curation, scorecard, earned authority
src/libraries/PolicyCall.sol      how a policy is called and its answer clamped (shared with the lens)
src/libraries/OraclePrice.sol     the capped Chainlink read, gap and valuation maths
src/interfaces/IFeePolicy.sol     the policy interface and SwapContext
src/policies/                     OracleGap, Momentum, Peg, Static
src/periphery/PolicyLens.sol      exact backtests by eth_call
test/                             unit, hostile-policy, earned authority, fuzz, parity, scorecard, economics, invariant, live-fork attacks
research/                         the data pipeline, and FINDINGS.md: the ledger of every premise tested
script/                           Deploy, LiveDemo
frontend/                         React app: overview, pool app, policy library
docs/img/                         screenshots
```

## Partner integrations

| Integration | What it does in Curia | Where in the code |
|---|---|---|
| **Unichain** | The hook, fee rules and pools are deployed on Unichain Sepolia | `script/Deploy.s.sol`, `deployments/1301.json` |
| **Chainlink** (ETH/USD price feed) | Values each scoring period at the market price (the curator ladder), and prices the oracle-gap fee rule | `src/libraries/OraclePrice.sol`, `src/policies/OracleGapPolicy.sol`, `CuriaHook._mark` in `src/CuriaHook.sol` |

No other partner integrations.

## Credits and originality

Curia was written during the UHI11 Hookathon. Its author took part in UHI10 with a different project (Lachesis);
Curia shares no code with it. Reused code, all credited:

- Uniswap **v4-core** and **v4-periphery**: the PoolManager, PositionManager and libraries the hook builds on, and the
  test utilities used in `test/` (`PosmTestSetup`, `Deploy`, `PoolSwapTest`).
- OpenZeppelin **`uniswap-hooks`**: the `BaseHook` contract `CuriaHook` extends.
- Chainlink's standard `latestRoundData` interface, read directly (`src/interfaces/IPriceFeed.sol`).

Everything else (the hook, the fee rules, the earned-authority ladder, the policy lens, the tests, the research and the
app) is original.
