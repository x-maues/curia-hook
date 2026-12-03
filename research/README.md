> **Superseded in part.** See [FINDINGS.md](FINDINGS.md) for every premise tested since, including the placebo test showing the 97% concentration below is mechanical.

# Is LP skill real, rare and persistent on Uniswap v4?

Faulo only makes sense if three things are true: most liquidity providers do not beat simply holding their tokens,
a small group does, and that group's edge persists. This study tests all three on a year of real Uniswap v4 data.

**Pool:** Uniswap v4 ETH/USDC, 0.05%, Ethereum mainnet
(`0x21c67e77068de97969ba93d4aab21826d33ca12bb9f565d8496e8fda8a82ca27`, read from its own `Initialize` event:
fee 500 pips, tick spacing 10, native ETH / USDC).
**Window:** 360 days, blocks 23,942,204 to 26,534,204, ending 1 December 2026. ETH ended at about $1,700.
**Data:** every `Swap` (633,219) and `ModifyLiquidity` event of the pool, and every PositionManager mint in the window
(430,151), straight from the chain. Nothing from a third-party API.

## Results

| | |
|---|---|
| Positions opened in the window (≥ $100) | 2,836 (2,377 regular, 459 just-in-time) |
| Regular LPs, all together | earned **$444,289** in fees, lost **$811,827** to holding: **−$367,538** |
| Regular positions that lost to holding | 31.3% (most of the rest are close to zero) |
| Wallets | 691, of which 52.8% beat holding |
| **Top 10% of wallets (69)** | **$81,594 of the $84,159 total positive alpha: 97%** |
| **Everyone else combined** | **−$449,132** |
| **Persistence within a wallet's history** (60 wallets with ≥ 4 positions) | Spearman **+0.26**, permutation **p = 0.02** |
| Earlier top quartile, later positions | beat holding 10/15 (median +0.097%) |
| Earlier bottom quartile, later positions | beat holding 8/15 (median +0.005%) |

Read plainly: LPs as a group lose money to holding; the money that is made is made by a few; and a wallet's past
results predict its future ones. The persistence effect is modest and real (p = 0.02), not dramatic. It is consistent
with two independent studies of Uniswap v3:

- BIS Working Paper 1227, *Decentralised dealers? Examining liquidity provision in decentralised exchanges*:
  liquidity provision is "confined predominantly to a small group of sophisticated" participants who "extract
  significantly higher profits" and "exhibit considerable skill". Its question is whether DEXs "democratise" liquidity
  provision. Its answer is no.
- Lyandres & Zaidelson, *Strategies, Returns, and Skill in Decentralized Finance* (Tel Aviv University working
  paper, December 2025): LP performance shows persistence and learning. (We could not retrieve the full text, so we
  cite only that summary.)

A simpler split, by calendar half rather than within each wallet, has only 21 wallets active in both halves. It points
the same way (Spearman +0.38, the first-half top quartile beat holding 4/5 times in the second half) but is too small
to claim, so we do not.

## Method

`analyze.py` replays the pool event by event:

- A position is a PositionManager NFT (`ModifyLiquidity` from PositionManager, `salt == tokenId`) **minted inside the
  window**; its owner is the mint recipient. Positions opened earlier are excluded rather than reconstructed partially.
- Token amounts for every liquidity change come from the exact concentrated-liquidity formulas at the pool price at
  that moment.
- **Fees:** each swap's fee (`|input| × fee / 10^6`) is credited to positions in range at the pre-swap tick, pro rata
  to their share of active liquidity (the previous swap's reported liquidity, adjusted by every add and remove that
  covers the current tick). A swap that crosses ticks is attributed at its starting tick: unbiased across positions,
  noisy for any single large swap. Attributed fees sum to $444k of the pool's $773k: the remainder belongs to
  just-in-time positions, positions opened before the window, and liquidity added outside PositionManager.
- **Alpha versus holding:** each withdrawal is compared with the same fraction of the deposited basket, **both at the
  price at that moment**; fees are valued when earned; positions still open are marked at the end. This is the same
  quantity Faulo's performance fee is charged on.

### A mistake worth recording

The first draft marked every exit against holding at the **end-of-window** price. ETH fell from about $4,000 to
$1,700 in the window, so any position that sold ETH and exited early looked like genius: the draft reported total alpha
of +$3.77M against $395k of fees. Alpha ten times the fees is impossible for liquidity provision, which is how it was
caught. Marking each exit at its own moment fixed it.

### Limitations

- One pool, one year. Other pairs and fee tiers may differ.
- Owners are mint recipients. A wallet that is a contract (a vault, a manager) is treated as one LP.
- Gas is not counted. It would lower every return, most for small, active positions.
- Fee attribution at the starting tick is an approximation (above).

## Reproduce

```bash
python3 fetch.py 360     # raw logs into data/ (about 650 MB; Tenderly's public gateway, MEV Blocker fallback)
python3 analyze.py       # prints everything above, writes data/report.json
```
