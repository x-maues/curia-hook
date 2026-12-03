"""Shared LP accounting for the studies.

A v4 Swap event reports the total swap fee. Since Uniswap's protocol fee switch reached this pool (block 25,623,220,
July 2026) that total is 625 pips: 500 to LPs, 125 to the protocol. LPs never see the protocol's cut, so it is removed
from the input side before anything is credited to LPs. (An earlier version of these scripts credited the full 625 to
LPs, overstating LP results from July on.)
"""

LP_FEE_PIPS = 500  # the pool's LP fee: 0.05%, static (no hook)


def word(d, i):
    return int(d[2 + 64 * i: 2 + 64 * (i + 1)], 16)


def signed(v):
    return v - (1 << 256) if v >= 1 << 255 else v


def decode_swap(e):
    """Raw swap amounts from the swapper's side, sqrt price, active liquidity, tick and total fee (pips)."""
    d = e["data"]
    return signed(word(d, 0)), signed(word(d, 1)), word(d, 2), word(d, 3), signed(word(d, 4)), word(d, 5)


def lp_flows(a0, a1, total_fee_pips):
    """What the LPs receive (positive) or pay out (negative), in raw units, after the protocol's cut of the input."""
    protocol = max(0, total_fee_pips - LP_FEE_PIPS) / 1e6
    lp0, lp1 = -a0, -a1
    if a0 < 0:  # the swapper paid token0: the protocol's cut never reaches LPs
        lp0 -= (-a0) * protocol
    if a1 < 0:
        lp1 -= (-a1) * protocol
    return lp0, lp1


def protocol_cut(a0, a1, total_fee_pips):
    """The protocol fee taken from this swap, raw units of the input token (token0, token1)."""
    protocol = max(0, total_fee_pips - LP_FEE_PIPS) / 1e6
    return ((-a0) * protocol if a0 < 0 else 0.0), ((-a1) * protocol if a1 < 0 else 0.0)
