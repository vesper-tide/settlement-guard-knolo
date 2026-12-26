# Rule 01 — DUST_STRANDED: Naive Truncation Strands Atomic Dust in Escrow

**Failure code:** `DUST_STRANDED`
**Keywords:** stranded dust, truncation, floor division, escrow conservation, atomic residual

## Problem
Splitting an integer escrow balance across weighted recipients by applying independent integer floor division per line (`floor(distributable * weight_i / sum(weights))`) leaves a positive remainder `0 < delta < N` permanently stranded in the escrow vault whenever `distributable * weight_i` is not divisible by `sum(weights)`.

## Counterexample
- Gross escrow: `100,000,000` micro-USDC (`100.000000 USDC`, 6 decimals), `0 bps` fee.
- Three equal recipients (`weight = 1` each): each receives `floor(100,000,000 / 3) = 33,333,333`.
- Disbursed sum: `99,999,999`. Residual `delta = +1` micro-USDC stays stranded in the escrow contract, causing exact-conservation assertions (`sum(payouts) + fee == gross`) to fail and leaving unclosed dust on-ledger.

## Required Fix
Compute exact integer quotients and exact integer remainders `(distributable * weight_i) % totalWeight` in `BigInt`, then distribute the exact `leftover = distributable - sum(quotients)` atomic units (`+1` each) using Hamilton Largest-Remainder ordering (`remainder DESC`, tie-broken by `recipientId` UTF-16 code units `ASC`).
