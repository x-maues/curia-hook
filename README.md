# Curia

**Curate the fee. Not the funds.**

Curia is a Uniswap v4 hook that lets a pool's owner hand its pricing to a policy contract, under limits fixed at
creation, with advance notice of every change, and a hook that has no permission to move a token. Every policy's
results are written on-chain by the hook, period by period, in a record nobody can edit.

![Curia overview: a live simulation of the Momentum policy pricing swaps](docs/img/overview.png)

### In thirty seconds

- **The problem.** On a year of Uniswap v4 ETH/USDC, swaps that continue the last price move cost LPs 9.28 USD per
  $10k. Small trades and reversals pay them. One flat fee charges all three the same.
- **The fix exists, but only for those who can build it.** Pricing that flow differently works; Uniswap Labs' own
  VolatilePair does it. Everyone else has to write and audit a hook, or trust someone with an upgradeable one.
- **Curia is the third option.** Any contract with one function can be the pool's policy. The curator schedules it,
  LPs see it coming and see a replay of what it would have charged, and the hook holds it to the limits on every swap.
  A broken policy costs a swap the fallback fee, never the swap.

Most of active liquidity management needs custody: moving ranges, rebalancing, allocating deposits. Pricing does not.
It is the one part of managing a pool that can be handed to someone else without handing them the liquidity. Morpho
separated *who holds the money* from *who sets the risk parameters*; Curia does the same for the LP fee.

| | |
|---|---|
| Hook, Unichain Sepolia | [`0xB61E150F2f39A528922282191021B030Ddab60c0`](https://sepolia.uniscan.xyz/address/0xB61E150F2f39A528922282191021B030Ddab60c0) |
| Tests | 58 tests and 5 stateful invariants offline; 7 attacks against the live deployment on a fork |
| App | `cd frontend && npm install && npm run dev` |

## The problem, measured

A year of Uniswap v4 ETH/USDC 0.05% on Ethereum (633k swaps). Every swap is marked one hour later from the LPs' side
([`research/toxicity.py`](research/toxicity.py)):

| Flow | LP result per $10k |
|---|---|
| Continues the last block's move | **−9.28** |
| Small trades | +0.59 |
| Reverses the last block's move | +1.27 |

One flat fee charges all three the same. Uniswap Labs' own VolatilePair hook prices this two-sidedly. Over the same 48
days its LPs lost 1.19 per $10k against 13.57 in the vanilla pool, while carrying 44% more volume
([`research/vp_compare.py`](research/vp_compare.py)). So the lever works. But VolatilePair and StablePair are Labs-only
pools behind a governance proxy. Anyone else who wants a managed fee has two choices: write and audit a hook, or trust
someone with an upgradeable one.

Curia is the third option. Policy is a plug-in, the curator is a role with bounded power, and the result is measured.

## Who it is for

The backtests on this data draw a clear line (FINDINGS #6, #10, #16, #17):

- **Where a cheaper twin pool sits next door**, ordinary flow charged more simply routes there. No momentum or size
  premium we tested beat a flat fee at the market rate. The right policy there is flat, and the scorecard will say so.
- **Where the pool *is* the venue**, flow has nowhere cheaper to go, and pricing works:
  - every size premium we tested recovered LP losses, from +$13k to +$1.9M a year on ETH/USDC;
  - momentum pricing recovered about 80% of long-tail launch losses.

  This covers long-tail pairs, a token's main pool, and a pair's main pool on a new chain.

Those pools mostly belong to issuers, DAOs and protocols with their own liquidity in them. That also answers *why
anyone curates*: the curator is the LP, protecting its own liquidity. It has no reason to write and audit a hook, and
no reason to hand an upgradeable one to someone else. Curia gives it a policy slot with a timelock, rails and a public
record, and nothing it has to trust.

### Why not just set the fee yourself?

Most curators will be the pool's own LP, and they do set it themselves. What they don't have is a way to do it
without writing, auditing and maintaining a hook, and without asking every other LP to trust an upgradeable contract.
Curia separates the two: the owner writes (or picks) a policy, and the LPs, holders and arbitrageurs dealing with the
pool can check the limits, see every change before it applies, and read the record. A Uniswap pool's fee tier is fixed
for life; a hook with an admin key can do anything. Curia sits between them.

## How it works

```
creator    ──(once)────────▶ rails: fee range, fallback fee, timelock, scorecard window. Never change.
curator    ──(timelocked)──▶ policy: any contract with getFee(SwapContext, bytes32) → (fee, bytes32)
anyone     ────────────────▶ executes a due proposal
every swap ────────────────▶ hook calls the policy (50k gas, staticcall, 64 bytes back), clamps, charges, books the flows
```

- **Pool creation.** `createPool` is the only way in. The hook's own `initialize` call skips `beforeInitialize`
  (`Hooks.noSelfCall`), and `beforeInitialize` reverts for everyone else, so no pool gets this hook without rails.
- **Pricing.** `beforeSwap` builds a `SwapContext` (tick, price, liquidity, direction, amount, timestamp) and calls the
  policy with the pool's 32-byte state word, which the hook stores between swaps. The hook clamps the answer to
  `[floor, maxFee]` and returns it with `OVERRIDE_FEE_FLAG`. If the policy reverts, runs out of gas, returns too little,
  or returns something that isn't a `uint24`, the swap pays the creator's fallback fee and goes through.
- **Curation.** A curator `propose`s a policy and floor. It waits out the timelock (5 minutes to 30 days, chosen at
  creation), then anyone can `activate` it, so every LP can see it coming and leave first. **`raiseFloor` is instant**,
  because tightening only protects LPs. It also cancels anything queued, so an emergency can't be undone by a change
  scheduled before it. Curator handoffs are timelocked too; handing to `address(0)` freezes the pool's pricing.
- **Scorecard.** `afterSwap` adds the LPs' side of every swap (the swapper's deltas, negated) to a time bucket. A
  bucket closes once it is a window old. When the next one closes, the first is marked at the pool's price before that
  swap: `lp1 + lp0 · P`, in currency1, the markout a market maker would run. Results accrue per policy era (markout,
  volume, swap count), and an era keeps its last bucket after a switch.
- **Backtests.** `PolicyLens.replay` runs any policy over a list of swap contexts through `PolicyCall`, the library
  the hook itself uses, via `eth_call`. During a timelock, LPs can see what the candidate would have charged on the
  pool's real recent flow, run by its deployed bytecode through the hook's own call path.

### Policies included

| Policy | What it does |
|---|---|
| `StaticFeePolicy` | One fee: what a vanilla pool charges, and the baseline. |
| `MomentumPolicy` | A base fee. Flow continuing the recent move pays a premium per tick of momentum, capped; flow reversing it gets a capped discount. Momentum is measured against an anchor tick that decays with a half-life *in seconds*, so splitting an order inside a second does not lower what it pays. A swap is priced from the pool's state before it, so the first swap of a move pays the base fee: momentum charges the flow that follows it. |
| `PegPolicy` | For pegged pairs. Past a deadband, swaps pushing away from the peg pay a surcharge that grows with distance; swaps toward it pay the base. Stateless. |

`research/policy.py` is a line-for-line Python mirror of `MomentumPolicy`, used for the backtests. `MomentumParityTest`
checks the two against each other on 960 generated swaps.

## Why it is safe to hand someone the fee

The hook's permission bits are `beforeInitialize | beforeSwap | afterSwap`, with no return-delta flag. Those bits are
part of its address, so no curator, policy or upgrade can make it take a token, change a swap's amounts, or stand
between an LP and their liquidity. The worst a curator can do is charge `maxFee` after a public timelock.

| Adversary | Attempt | Result | Test |
|---|---|---|---|
| Curator | Raise fees to farm LPs' exits | Capped by `maxFee`; visible for the full timelock | `test_Activate_WaitsForTheTimelock_ThenAnyoneCanRunIt`, `test_Fee_IsHeldBetweenTheFloorAndTheCap` |
| Curator | Lower the floor, or undo an emergency raise | Lowering waits; `raiseFloor` cancels the queue | `test_LoweringTheFloor_WaitsForTheTimelock`, `test_RaiseFloor_CancelsAQueuedLoosening` |
| Policy | Revert, burn gas, return-bomb, return short, return an oversize fee, write state, re-enter | Fallback fee; the swap succeeds | `test_RevertingPolicy_ChargesTheFallback`, `test_GasBurningPolicy_ChargesTheFallback`, `test_ReturnBomb_IsIgnored`, `test_ShortReturn_ChargesTheFallback`, `test_FeeThatIsNotAUint24_ChargesTheFallback`, `test_PolicyThatTriesToWrite_ChargesTheFallback`, `test_PolicyCannotReenterTheHook` |
| Policy | Block LPs from leaving | Liquidity changes never call the policy | `test_LPs_CanAlwaysLeave_EvenWithABrokenPolicy` |
| Swapper | Forward just too little gas, so the policy fails and the swap pays the fallback | The hook reverts `InsufficientGas` instead, across a gas sweep | `test_StarvingGas_NeverBuysTheFallbackFee` |
| Curator | Raise the floor, then rely on a failing policy to charge the lower fallback | The fallback is held to the floor too | `test_FailingPolicy_UnderARaisedFloor_PaysTheFloor` |
| Anyone | Initialize a pool with this hook directly, without rails | Reverts | `test_DirectInitialize_IsRejected` |

`test/LiveAttacks.t.sol` runs the same attacks against the **deployed** hook and pool on a fork of Unichain Sepolia:
the address-encoded permissions, a stranger curating, the curator skipping the notice or leaving the rails, a
gas-burning policy, a failing policy under a raised floor, and a gas sweep by a starving swapper (48 limits rejected, 64
paid the policy fee, none paid the fallback). It is skipped unless `UNICHAIN_SEPOLIA_RPC` is set.

`test/CuriaInvariant.t.sol` runs a stateful campaign. A curator keeps proposing well-behaved and hostile policies,
swappers trade, an arbitrageur trades too, LPs come and go, and time passes. The campaign reaches activations of
hostile policies. Five invariants hold over 64 × 60 calls (256 × 120 in the `ci` profile):

- every swap paid a fee inside the rails;
- nothing activated before its timelock;
- no LP was ever blocked from removing liquidity;
- the floor stayed inside the rails;
- the scorecard's volume and swap counts match an independent count, era by era.

## Evidence

- **The scorecard tells informed flow from noise.** An arbitrageur following an outside price leaves LPs a negative
  markout; balanced two-way flow leaves a positive one (`test_InformedFlow_ScoresNegative_NoiseScoresPositive`). The
  markout matches a hand computation exactly (`test_Markout_IsTheBucketsFlowsAtTheLaterPrice`).
- **The choice of policy shows up in the record.** Two pools with identical liquidity see identical order flow: a
  trending outside price that an arbitrageur follows in pieces, plus small two-way trades. LP markout is −43.76 USDC under
  a static 0.05% and −27.37 under Momentum with the same base, **37% less loss**. The small trades paid exactly the same
  in both pools (`test_Momentum_ScoresBetterUnderInformedFlow_AndOrdinaryTradesPayTheBase`).
- **The backtest is exact.** Replaying the swaps a policy priced through `PolicyLens` gives the same fees, swap for
  swap, and the same final state (`test_Lens_ReplaysExactlyWhatTheHookCharged`).
- **Gas.** With Momentum as the policy, a steady-state swap costs 50,657 gas more than in a hookless pool
  (`test_GasOverhead`).

### Live on Unichain Sepolia

`script/Deploy.s.sol` deployed against the real v4 PoolManager and PositionManager, and opened the WETH/USDC pool at
the live Chainlink ETH/USD price. `script/LiveDemo.s.sol` then drove it on-chain:

1. Era 0, `StaticFeePolicy` at 0.30%: two-way trades and a run of buys. Every swap paid 0.30%.
2. The curator proposed `MomentumPolicy` (0.30% base). `activate` reverted `TooEarly` until the 10-minute timelock had
   passed, then succeeded.
3. Era 1: a run of buys paid 0.30%, 0.49%, 0.67%, 0.85%, then 1.00%. The policy asked for 1.05% and the 1% rail clamped
   it. Sells against the move paid 0.25%.

All addresses are in [`deployments/1301.json`](deployments/1301.json).

## What this does not prove

The research behind this project also turned up two results that cut the other way. Both are on record in
[`research/FINDINGS.md`](research/FINDINGS.md).

- **No premium we tested wins under routing competition** (#6, #16, #17). That holds for one-sided momentum, the
  two-sided momentum `MomentumPolicy` ships, and size premiums. Our competition model gives a discount no extra volume,
  so it is pessimistic about two-sided pricing, and VolatilePair's live record says the real answer can differ. The "37%
  less loss" result above is a single-venue test, the optimistic case. This is why Curia is aimed at pools that are the
  venue, and why it ships a scorecard rather than a claim.
- **Third-party dynamic-fee hooks have no demonstrated demand yet** (#13): about $10M a week on Ethereum, against $374M
  for StablePair. Curia's bet is that what was missing is bounded trust and a verifiable record, not the pricing logic.
  That bet is not proven here.

## Known limitations

- **Pool-key squatting.** The first caller of `createPool` for a key sets its rails and curator, so someone can take the
  obvious WETH/USDC key first. LPs see the curator and rails before depositing, and a different `tickSpacing` gives a
  fresh key.
- **The markout includes the protocol fee** when one is switched on, because it is computed from swap deltas.
- **Marking is at spot.** A bucket is valued at the pool's own price, not an outside oracle. That is enough to compare
  policies on the same pool. Someone who manipulates the price at the moment of marking skews the mark and pays for the
  manipulation.
- **The record measures the pool, not a curator's skill or any one LP's return.** It is the markout of the flow the
  pool traded, by the policy that priced it. It says nothing about individual positions' ranges or entry times.
- **Eras are not controlled experiments.** Each era faces whatever market it gets, so a calmer week flatters its policy.
  Compare markout per unit of volume across comparable periods, and use the lens for fee-schedule comparisons on the same
  flow. The lens replays fees, not how flow would have reacted to them.
- **Two activations within one window** can mark a bucket before a full window has passed.
- **Bucket sums are `int128`.** They hold the net flow of one window, which is bounded by the pool's reserves.
- **A policy gets 50k gas.** A policy that needs more always fails and charges the fallback. That is the point of the cap.
- **Testnet pool.** The demo pool is deliberately tiny, and nobody arbitrages a testnet, so `LiveDemo`'s `arb` step plays
  that role by swapping back to the Chainlink price.

## The app

Three pages, all reading the live deployment.

- **Overview.** What Curia is, a running simulation of the deployed Momentum policy, the live pool's numbers and a
  ticker of its real swaps, and a playground: drag the price away from its anchor and read the fee each direction pays.
- **App.** The pool: live fee for a buy and a sell, limits, notice period and curator; every swap's fee charted by
  policy period; a side-by-side replay of any candidate policy on the pool's recent swaps; the LP markout record; a
  swap panel quoting through Uniswap's v4 Quoter (so the quote includes the live policy fee); curator controls.
- **Policies.** The library (Static, Momentum, Peg) with parameters read from the contracts, the active policy's live
  state, and what it takes to write one.

![The app: fees charged per swap, by policy period](docs/img/app.png)

![The policies page: the Momentum curve, with the live pool marked](docs/img/policies.png)

## Run it

```bash
forge test                                          # 58 tests + 5 invariants, offline
UNICHAIN_SEPOLIA_RPC=https://sepolia.unichain.org \
  forge test --match-contract LiveAttacks -vv       # the attacks, against the live deployment on a fork
FOUNDRY_PROFILE=ci forge test                       # deeper invariant campaign
forge test --match-path test/Economics.t.sol -vv    # the policy comparison and gas numbers

# Unichain Sepolia; pass your key through your own wallet config, never commit it
forge script script/Deploy.s.sol --rpc-url $RPC --broadcast
STEP=trade forge script script/LiveDemo.s.sol --rpc-url $RPC --broadcast   # also: trend, arb, propose, activate

cd frontend && npm install && npm run dev
```

## Layout

```
src/CuriaHook.sol                 the hook: creation, pricing, curation, scorecard
src/libraries/PolicyCall.sol      how a policy is called and its answer clamped (shared with the lens)
src/interfaces/IFeePolicy.sol     the policy interface and SwapContext
src/policies/                     Static, Momentum, Peg
src/periphery/PolicyLens.sol      exact backtests by eth_call
test/                             unit, hostile-policy, fuzz, parity, scorecard, economics, invariant, live-fork attacks
research/                         the data pipeline, and FINDINGS.md: the ledger of every premise tested
script/                           Deploy, LiveDemo
frontend/                         React app: overview, pool app, policy library
docs/img/                         screenshots
```

Built on Uniswap v4-core and v4-periphery, and the `BaseHook` from OpenZeppelin's `uniswap-hooks`. No other code is
reused.
