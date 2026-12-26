# Rule 03 — ORDER_DRIFT: Running-Remainder Balancing Hides Permutation-Dependent Payout Drift

**Failure code:** `ORDER_DRIFT`
**Keywords:** running remainder, penny accumulation, permutation order drift, idempotent digest

## Problem
A running-remainder ("penny accumulation") loop carries each line's fractional remainder into the next recipient so the total always equals `gross` (`delta == 0`). Total-only reconciliation checks pass, masking a silent determinism bug: changing the input array order of recipients moves the extra atomic unit(s) to different recipients and flips the settlement digest across retries.

## Counterexample
- Gross escrow: `100,000,000` micro-USDC across 3 equal recipients `[worker-alpha, worker-beta, worker-gamma]`.
- Forward order gives `worker-alpha: 33,333,333`, `worker-beta: 33,333,333`, `worker-gamma: 33,333,334` (`delta = 0`).
- Reversed order `[worker-gamma, worker-beta, worker-alpha]` gives `worker-alpha: 33,333,334` (`delta = 0`). Both batches balance on paper, yet their payout vectors and SHA-256 settlement digests diverge.

## Required Fix
Canonicalize recipients by `recipientId` (UTF-16 code-unit order) and break largest-remainder ties by `(remainder DESC, recipientId ASC)` so all `N!` input permutations yield byte-identical payout vectors and settlement hashes.
