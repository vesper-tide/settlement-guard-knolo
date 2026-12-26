# Rule 02 — ESCROW_OVERDRAFT: Independent Per-Line Half-Up Rounding Overdraws Escrow

**Failure code:** `ESCROW_OVERDRAFT`
**Keywords:** escrow overdraft, per-line half-up rounding, revert, ERC20InsufficientBalance

## Problem
Applying independent per-line half-up rounding (`floor((distributable * weight_i + totalWeight / 2) / totalWeight)`) to every recipient can cause the sum of rounded payouts to exceed the funded escrow balance (`delta = gross - (sum(payouts) + fee) < 0`).

## Counterexample
- Gross escrow: `100,000,001` micro-USDC, `0 bps` fee, split across 3 equal recipients (`weight = 1` each).
- Exact quota per recipient is `33,333,333.666...`. Independent half-up rounds every line up to `33,333,334`.
- Sum of payouts is `100,000,002`, overdrawing the escrow by `1` atomic unit (`delta = -1`) and triggering an on-chain `ERC20InsufficientBalance` batch revert on the final transfer.

## Required Fix
Never round payout lines independently. Use Hamilton Largest-Remainder allocation so at most `leftover = distributable - sum(floor_i)` recipients receive `+1` atomic unit, guaranteeing `sum(payouts) + fee == gross` with zero overdraft.
