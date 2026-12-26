# Rule 06 — PARTIAL_REFUND_LEAK: Partial Release Refunds Omitting Non-Refundable Tranche Fees

**Failure code:** `PARTIAL_REFUND_LEAK`
**Keywords:** partial release, refund conservation, non-refundable tranche fee, unbacked deficit

## Problem
In milestone or partially released escrows where the protocol charges a non-refundable fee on each released tranche (`releasedFee = floor(released * feeBps / 10000)`), computing the poster's remaining refund naively as `gross - released` omits `releasedFee` and authorizes an unbacked payout exceeding the remaining escrow balance.

## Counterexample
- Gross funded escrow: `100,000,000` micro-USDC (`100.00 USDC`), `500 bps` (`5%`) fee on released work.
- Stage 1 releases `40,000,000` to the worker plus `2,000,000` non-refundable protocol fee (`42,000,000` spent; `58,000,000` left in escrow).
- A naive cancel/refund computing `gross - released = 60,000,000` creates an unbacked deficit of `2,000,000` micro-USDC (`40M + 2M + 60M = 102M > 100M`), reverting or draining pooled vault liquidity.

## Required Fix
Enforce cumulative escrow conservation on every refund: `maxSafeRefund = gross - released - releasedFee`, and assert `released + releasedFee + refund <= gross` before signing or emitting settlement instructions.
