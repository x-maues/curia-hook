# Research

Before writing the contracts, we tested 20 ideas on real chain data. Most failed. The two that shaped Curia:

| | Result |
|---|---|
| **Oracle gap pricing survives competition** (finding #18) | On a year of Uniswap v4 ETH/USDC (633,141 swaps), charging trades that close a gap with the market half the gap left LPs **$245k a year better off** than a flat fee, about 40% of their loss, even with a cheaper pool next door taking any trade we priced out. Momentum and size premiums, the usual answers, did not beat a flat fee (#16, #17). |
| **The ladder restricts curators who hurt LPs** (finding #19) | Replaying the hook's ladder over the same year, a curator whose pricing hurt LPs spent **89% of the year on probation**. It's a safety rail, not a skill score: it barely tells a good policy from a plain flat fee. |

These are simulations on real trades, not realised revenue.

**Every premise, including the ones that failed, is in [FINDINGS.md](FINDINGS.md).**

## Run it

```bash
python3 oracle_gap.py   # finding #18
python3 ladder.py       # finding #19
```

Each script fetches the chain data it needs from public endpoints. Raw caches go to `data/` and are not committed.
