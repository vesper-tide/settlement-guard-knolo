# Rule 05 — FEE_ORDER_MISMATCH: Post-Split Line Fees Drift Against Contract-Level Gross Fee

**Failure code:** `FEE_ORDER_MISMATCH`
**Keywords:** post-split line fee, basis mismatch, contract gross fee, fee-first allocation

## Problem
When an escrow contract deducts a single protocol fee at the gross level (`contractFee = floor(gross * feeBps / 10000)`), deducting `floor(lineGross * feeBps / 10000)` independently from each recipient line after splitting produces `sum(lineFees) < contractFee` because floor truncation compounds across every recipient.

## Counterexample
- Gross escrow: `10,000,000` micro-USDC (`10.000000 USDC`), `275 bps` (`2.75%`) fee across 3 equal recipients.
- Contract gross fee: `floor(10,000,000 * 275 / 10000) = 275,000`.
- Per-line post-split fee: gross split gives `3,333,334`, `3,333,333`, `3,333,333`; each line's truncated fee is `floor(line * 275 / 10000) = 91,666`, summing to `274,998`.
- Fee drift: `275,000 - 274,998 = +2` micro-USDC uncollected by line accounting while withheld by the escrow contract, causing a `delta = -2` settlement mismatch.

## Required Fix
Follow a strict **fee-first** sequence: compute the single protocol fee once on gross (`fee = (gross * feeBps) / 10000n`), compute `distributable = gross - fee`, and allocate `distributable` across recipients using Hamilton Largest-Remainder so `sum(payouts) + fee === gross`.
