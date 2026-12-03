# Research ledger: every premise tested for UHI11

This file supersedes the conclusions in `README.md` in this folder. That README describes the first study. Its headline
("top 10% of wallets earn 97%") was later shown to be mechanical by the placebo test below.

All numbers come straight from chain logs (Tenderly public gateway for Ethereum, the official Robinhood Chain RPC). No
third-party APIs were used. LP results are "markouts": the LP side's token flows from a swap, valued at the pool's own price
some time later (1 hour unless stated). Negative means the flow was informed and LPs lost to it.

## Premises and verdicts

| # | Premise | Method (script) | Result | Verdict |
|---|---|---|---|---|
| 1 | LP skill is concentrated and persists, so copying top LPs pays (Faulo's original thesis) | `analyze.py`, `placebo.py` on a year of v4 ETH/USDC 0.05%, Ethereum (633k swaps, 2,836 positions) | Top-10% share of 96.2% under shuffled wallets (p = 0.13): concentration is mechanical. Within-wallet persistence: Spearman 0.26, p = 0.02, about +0.1% | ❌ |
| 2 | LPs in tokenized stocks lose at market-session boundaries ("Opening Bell") | `rh/sessions.py`, SPY/USDG on Robinhood Chain, 53 days, $71M | LPs profit on weekends (+0.56 per $10k) and at the reopen (+0.88). They lose in regular hours (−1.05) and at the open (−1.68). Total about −$2k | ❌ |
| 3 | Managers pay real money to rebalance, which in-pool counterflow could capture | `rebalances.py` | 4 in-pool rebalance swaps in a year, about $2 | ❌ |
| 4 | Smarter placement or regime timing fixes LP losses | `regimes.py` | LPs lose in every trailing-volatility quintile. Skipping the worst fifth halves the loss but never makes LPing profitable | ❌ |
| 5 | Toxic flow can be identified at swap time | `toxicity.py` | Continuing-momentum flow −9.28 per $10k. Trades over $50k (0.3% of swaps) cause 53% of the loss. Small (+0.59) and reversing (+1.27) flow is profitable | ✅ |
| 6 | Pricing that toxicity recovers LP losses | `counterfactual.py`, `backtest.py`, `policy.py` (an exact Python mirror of `FlowPricing.sol`) | Baseline −$628,904 a year. Model A (flow doesn't leave): a +0.30% momentum premium gives +$729k. **Model B (ordinary flow charged more routes to the cheaper pool): every surcharge policy loses $38–91k** | ❌ under competition |
| 7 | Natural experiment: Labs' VolatilePair vs vanilla, same pair and dates | `vp_compare.py` | Ethereum, 48 days: −1.19 vs −13.57 per $10k, with 44% more volume. Robinhood, 10.5 days, $434M: VolatilePair +0.05; vanilla 0.05% +1.13 (mostly retail flow, a selection effect); vanilla 0.01% −0.49 | ✅ two-sided pricing works, and Labs already owns it |
| 8 | LP capital is misallocated across venues and an allocator can capture it | `venues.py`, 120 days, 4 ETH/USDC venues, per unit of active liquidity | v3 0.05% 4,458; VolatilePair 2,294; v4 0.05% 1,797; v3 0.30% −907. Following last week's best venue (81,085) ≈ staying in v3 0.05% (80,176) | ❌ |
| 9 | The biggest LP loss on Robinhood Chain is fixable | `rh/painmap.py`, 60 most active pools, one day | Hooked long-tail pools −$5.55M. 92% of it falls in a token's first hour (−7,784 per $10k): launch sniping, which Uniswap CCA and anti-snipe hooks already address | ❌ off-theme, owned |
| 10 | Long-tail pricing would recover launch losses | `rh/longtail_cf.py` | Aggressive momentum pricing recovers about 80% (model A, single venue) | ✅ but launches are off-theme |
| 11 | A copy-LP market exists in Robinhood memecoin pools (as on Solana's Meteora) | `ModifyLiquidity` scan, `rh/modliq_128.json` | 46 long-tail pools: one launchpad position each, LP fee 0–100 pips, no third-party LPs | ❌ |
| 12 | Token issuers need trustless delegated LP management | web (DefiLlama, Arrakis docs) | Arrakis Pro is already non-custodial for issuers; TVL $49M and falling (−18.9% in 30 days) | ❌ owned and small |
| 13 | Third-party curated fee policies have demand ("open StablePair") | `market/dynshare.py`, Ethereum v4, last 7 days | Static, no hook: $1.69B. StablePair (2 Labs pools): $374M. All other dynamic-fee hooks combined: about $10M, although 3,090 dynamic-fee pools exist | ❌ no demonstrated demand |
| 14 | An on-chain "LP truth" primitive is needed | reasoning | A position's result against holding = fees (already on-chain) + a function of its entry and exit prices. Periphery code can compute it | ❌ hook not essential |
| 15 | LPs in stock-token v4 pools lose at dividend and split multiplier changes (ERC-8056) | `rh/corpaction_pools.py`, `rh/corpaction_analyze.py`, Robinhood corporate-actions API (54 actions) | Thin pools: COST has 104 v4 pools, but only 1-4 swaps a day around its dividend. Stock-token v4 volume is about $0.6M a day, almost all SPY/USDG. Dividend jumps are 0.1-2%; splits keep value per token constant by design. At most hundreds to low thousands of dollars per event | ❌ too small; stock liquidity lives on RFQ, the Rialto propAMM and Lighter |
| 16 | Two-sided momentum pricing (Curia's `MomentumPolicy`) survives routing competition, where one-sided surcharges did not (#6) | `two_sided.py`: model B, 36 two-sided and one-sided settings, same year of ETH/USDC | No setting beats a flat 0.05%. Every premium sheds ~20% of volume; discounts cost fees with no volume gained (the model credits none). Best non-flat: −$7k/yr. Test-suite parameters: −$539k/yr. Under model A (single venue) premiums help, up to +$71k/yr | ❌ under model B; model B is pessimistic for discounts, so open, not settled |
| 17 | A size premium (large trades cause most LP loss, #5) survives routing competition | `size_premium.py`: thresholds $5k–$250k, premiums 0.01–0.30% | Model B: every setting loses to flat (best −$12k/yr, and it flips sign between halves of the year). Model A: every setting wins, +$13k to +$1.9M/yr. Splitting would also defeat a pure size rule | ❌ under B, ✅ under A. Read with #6, #10 and #16: **fee policy pays where the pool is the venue (long-tail, issuer and DAO pools, a pair's main pool on a new chain) and not where a cheaper twin sits next door.** That is Curia's market |

## Corrections made along the way (kept on purpose)

- Marking exits at the end-of-window price booked market timing as skill (+$3.77M). Fixed by marking each exit at its own moment.
- The v4 protocol fee (125 of 625 pips from block 25,623,220) was first credited to LPs. `lp.py` removes it.
- "Vanilla LPs lose 12× more per unit of liquidity than VolatilePair's" came from a single liquidity snapshot and was wrong.
- Hyperbolic decay had a fat tail, so the anchor decay is now exponential.
- Robinhood VolatilePair vs vanilla is a flow-selection effect, not evidence that parameters need per-venue tuning.

## Landscape facts (late 2026)

- Uniswap Labs hooks: VolatilePair; StablePair (upgradeable through a governance proxy, Labs-only pool creation, the top
  dynamic-fee venue on Ethereum); DualPool; Permissioned Pools; aggregator hooks (Fluid, Curve, PancakeSwap and others,
  live 2026-10-22 on Ethereum, Base and Robinhood Chain); Continuous Clearing Auctions for launches.
- Other UHI11 entries in this theme mostly build curated LP vaults that pay the curator for beating a benchmark
  (HODL, a passive twin, LVR). None we found curates fee policy.

## Data

Raw caches are gitignored (hundreds of MB). Every script re-fetches what it needs.

- `data/`: Ethereum ETH/USDC v4 swaps, modifies and mints for 360 days; VolatilePair swaps; v3 0.05% and 0.30% swaps; all
  v4 Initialize events (`eth_v4_inits.json`, 217,553 pools); 7 days of all v4 swaps (`eth_v4_swaps7d.json`, 860,276)
- `rh/`: Robinhood Chain pools, session swaps, pain-map day, long-tail ModifyLiquidity
