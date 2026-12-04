# Curia

**Curate the fee. Not the funds.**

Curia is a Uniswap v4 hook that lets a pool hand its pricing to a curator without handing over its liquidity. The
curator sets the fee rule, inside limits the pool's creator fixed at launch. They can never touch the funds. If their
pricing keeps costing LPs money, they lose authority, and then the job.

![Curia](docs/thumbnail.png)

| | |
|---|---|
| Hook on Unichain Sepolia | [`0x4742898c44eb88Ad2A832E823352124691B060C0`](https://sepolia.uniscan.xyz/address/0x4742898c44eb88Ad2A832E823352124691B060C0) |
| Live pool | WETH/USDC, scored against Chainlink ETH/USD. Its curator has been promoted, demoted, and replaced on-chain. |
| Tests | 103 offline, plus 8 attacks run against the live deployment |
| Research | A year of real Uniswap trades, 20 ideas tested: [`research/FINDINGS.md`](research/FINDINGS.md) |

---

## The problem

- In one year of Uniswap v4 ETH/USDC trading, **LPs lost $619k** to better-informed flow, much of it arbitrage
  closing a stale price.
- A flat fee charges that arbitrageur exactly what it charges everyone else.
- Fixing it means someone has to actively manage the pool's pricing. Today that means a formula fixed in advance, or
  trusting an operator with real control over the pool.

**Curia separates pricing from custody.** Someone can be trusted with a pool's pricing without being trusted with
its money, and the hook enforces that relationship on its own.

## How it works

Three roles:

| Role | What they do |
|---|---|
| **Creator** | Opens the pool and sets the rules once: the fee range, the notice period, and whether a failing curator can be replaced. These never change. |
| **Curator** | Chooses the pool's fee rule, inside their current limits. Every change is announced in advance. |
| **Anyone** | Scores a finished period, runs a change once its notice is over, and takes the seat when it opens. |

On every swap, the hook asks the fee rule for a fee, holds the answer inside the curator's limits, and charges it. If
the rule fails, the swap pays a safe fallback fee and still goes through.

Every period, the hook scores how the pool's LPs did, valued at Chainlink's price, so no trade in the pool can move
its own score. That score moves the curator on a ladder:

```
Creator's limits   0.01% – 1.00%    5 min notice    ← earned
Established        0.10% – 0.70%   10 min notice    ← earned
Probation          0.20% – 0.40%   15 min notice    ← every new curator starts here
```

- **Good periods in a row:** up a rung. More freedom, shorter notice.
- **A bad period:** down a rung. Anything scheduled is cancelled.
- **Repeated losses on probation:** the seat opens. **Anyone can take over,** starting on probation with nothing
  scheduled. No admin, no vote. (The creator can choose "never" at launch; then a failing curator is only restricted.)

A fee rule is any contract with one function, `getFee`. Any developer can write one, and any curator can switch to it.

## Why this is different

| Approach | What it manages | Who is accountable |
|---|---|---|
| Dynamic-fee hooks | The fee, by a programmed formula | Whoever deployed the code |
| Managed LP vaults | Where the liquidity sits | A manager with control of the capital |
| **Curia** | **The pool's pricing, delegated** | **A curator with bounded authority, removed on-chain when LPs lose** |

Curia is not a better fee formula. It's the layer above the formula: who gets to choose it, within what limits, and
what happens when they're wrong. It stacks with the others: a curated vault can provide liquidity to a Curia pool.

## The fee rule we ship: Oracle gap

When the pool's price lags Chainlink, the trade that closes the gap pays half of it on top. Everyone else pays the base
fee. At a 1% gap, the gap-closing trade pays 0.80% instead of 0.30%.

We picked it by testing, not by guessing. On a year of real ETH/USDC trades (633,141 swaps), with a cheaper pool next
door taking any trade we priced out:

| Fee rule | Against a flat fee, with a cheaper competing pool |
|---|---|
| **Oracle gap** | **+$245k a year for LPs (40% of their loss)**, out of sample |
| Momentum premium | no setting beats flat |
| Size premium | no setting beats flat |

This is a simulation on real trades, not realised revenue. Half the gap, not all of it: charging the whole gap would
stop arbitrage, leave the pool stale, and cost LPs more. The contract refuses a 100% share.

The ladder was replayed over the same year too. A curator whose pricing hurt LPs spent **89% of the year on
probation**.

## Why it's safe to hand someone the fee

The hook only runs when a pool is created and around each swap, and it has no permission to change a swap's amounts. Those permissions
are fixed in its address, so no curator, fee rule or upgrade can make it take a token or stop an LP from leaving
(`test_Permissions_CannotTouchFunds`).

| Who | Tries to | What happens | Test |
|---|---|---|---|
| Curator | Charge more than their limits | Capped on every swap | `test_Fee_IsHeldBetweenTheFloorAndTheCap` |
| Curator | Change pricing without warning | Waits out the full notice | `test_Activate_WaitsForTheTimelock_ThenAnyoneCanRunIt` |
| Curator | Keep a scheduled change through a demotion | The demotion cancels it | `test_MissedEpoch_Demotes_AndCancelsWhatWasQueued` |
| Curator | Avoid a bad score by pricing all trading away | Counts as a miss | `test_PricingFlowAway_DoesNotHoldATier` |
| Curator | Hand the seat to a fresh wallet to keep their rung | The new curator starts on probation | `test_NewCurator_StartsOnProbation` |
| Curator | Keep failing and hold the seat | After the creator's limit, anyone can take it | `test_Seat_OpensAfterStrikesOnProbation_AndAnyoneCanClaimIt` |
| Curator | Reclaim their own open seat | Rejected | `test_Seat_TheFailingCuratorCannotReclaimItWithTheSameWallet` |
| Anyone | Move the price to fake a good score | The score uses Chainlink's price, not the pool's | `test_BucketsAreMarkedAtTheMarket_NotThePool` |
| Fee rule | Revert, burn gas, or return garbage | The swap pays the fallback fee and goes through | `test_RevertingPolicy_ChargesTheFallback`, `test_GasBurningPolicy_ChargesTheFallback` |
| Fee rule | Trap LPs | Adding and removing liquidity never calls the rule | `test_LPs_CanAlwaysLeave_EvenWithABrokenPolicy` |
| Oracle | Go stale or fail | The pool keeps trading at the base fee | `test_DeadFeed_ThePoolKeepsTrading` |
| Swapper | Starve the fee rule of gas to get the fallback fee | The swap reverts instead | `test_StarvingGas_NeverBuysTheFallbackFee` |

A fuzz test drives random runs of good and bad periods and checks after each one that the curator never leaves the
creator's limits (`testFuzz_TheLadderNeverLeavesTheRails`). `test/LiveAttacks.t.sol` repeats the main attacks against
the deployed contracts on a fork of Unichain Sepolia.

## Limits

- **Unaudited, and on testnet.** The live pool is a demo, with 5-minute scoring periods; a real pool would use hours or
  days.
- **Paying independent curators is not solved.** A hook can't tell who owns the liquidity, so a curator fee can be
  farmed. We didn't ship one. Today the natural curator is whoever owns the liquidity: a token team, a DAO, a market
  maker.
- **The ladder is a safety rail, not a skill score.** It reliably restricts curators who hurt LPs; it does not rank good
  ones. The evidence is one pair over one year.

Everything we tested, including what failed, is in [`research/FINDINGS.md`](research/FINDINGS.md).

## The app

Every page reads the live deployment. Browse pools, launch a curated pool for any pair, see a pool's rules and its
curator's ladder, schedule a change as the curator, score a period or take an open seat as anyone, and swap or add
liquidity.

![The curator's ladder on the live pool](docs/img/authority.jpg)

## Run it

```bash
forge test                                          # 103 tests, offline
UNICHAIN_SEPOLIA_RPC=https://sepolia.unichain.org \
  forge test --match-contract LiveAttacks -vv       # 8 attacks against the live deployment, on a fork
cd frontend && npm install && npm run dev           # the app
cd research && python3 oracle_gap.py && python3 ladder.py   # the backtests
```

## Layout

```
src/CuriaHook.sol               the hook: pool creation, pricing, curation, scoring, the ladder, the seat
src/policies/                   fee rules: OracleGap, Momentum, Peg, Static
src/libraries/                  how a rule is called and capped; the Chainlink read
src/periphery/PolicyLens.sol    replays any rule on a pool's past swaps
test/                           unit, hostile rules, ladder, fuzz, invariants, live-fork attacks
research/                       the backtests and FINDINGS.md
script/                         Deploy, LiveDemo, stage.sh
frontend/                       the app
```

## Partner integrations

| Partner | What it does in Curia | Where in the code |
|---|---|---|
| **Unichain** | The hook, fee rules and live pool are deployed on Unichain Sepolia | `script/Deploy.s.sol`, `deployments/1301.json` |
| **Chainlink** (ETH/USD) | Prices the Oracle gap fee rule, and values each scoring period for the ladder | `src/libraries/OraclePrice.sol`, `src/policies/OracleGapPolicy.sol`, `CuriaHook._mark` in `src/CuriaHook.sol` |

## Credits

Curia was written during the UHI11 Hookathon. Its author took part in UHI10 with a different project (Lachesis); Curia
shares no code with it. It builds on Uniswap **v4-core** and **v4-periphery**, OpenZeppelin's **uniswap-hooks**
(`BaseHook`), and Chainlink's standard `latestRoundData` interface. Everything else (the hook, the fee rules, the
ladder, the lens, the tests, the research and the app) is original.
