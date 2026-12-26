# Settlement Guard (`settlement-guard-knolo`)

**Can three identical-total payout batches still drift off-ledger?**

Settlement Guard is an original **Apache-2.0** Knolo Knowledge Pack paired with a deterministic `BigInt` settlement-conservation auditor, offline browser explorer (`index.html`), and six caller-redacted portable query receipt bundles (`knolo-receipt-bundle-v1`).

A receipt is an integrity check over retrieval and policy state. It does not prove a domain claim on its own — `audit.mjs` and `test/allocator.test.mjs` independently verify every integer invariant locally.

## The Six Settlement Failure Rules in This Pack

| Rule Card | Code | Failure Mode Caught on Synthetic Ledgers |
|---|---|---|
| `skills/dust-stranded/SKILL.md` | `DUST_STRANDED` | Naive floor division on `100,000,000 / 3` leaves `+1` micro-unit permanently stranded in escrow (`99,999,999 != 100,000,000`). |
| `skills/escrow-overdraft/SKILL.md` | `ESCROW_OVERDRAFT` | Per-line half-up rounding on `100,000,001 / 3` allocates `100,000,002` (`delta = -1`), reverting the final batch transfer. |
| `skills/order-drift/SKILL.md` | `ORDER_DRIFT` | Running-remainder ("penny accumulation") balances to `delta = 0` in every order, hiding a silent determinism bug: reversing recipients shifts `+1` atomic unit across workers and flips the settlement digest (`982ab0d34bc4` vs `ab2ba009cca7`). |
| `skills/float-drift/SKILL.md` | `FLOAT_DRIFT` | IEEE-754 `Number` rounds `1.005 * 100` (`100.49999999999999`) to `100` instead of `101` and loses precision on 18-decimal Wei amounts above `Number.MAX_SAFE_INTEGER`. |
| `skills/fee-order-mismatch/SKILL.md` | `FEE_ORDER_MISMATCH` | Deducting `275 bps` fee per-recipient after splitting `10,000,000` sums to `274,998` vs contract gross fee `275,000` (`drift = +2`). |
| `skills/partial-refund-leak/SKILL.md` | `PARTIAL_REFUND_LEAK` | Refunding `gross - released` (`60,000,000`) after releasing `40,000,000` with a `500 bps` (`2,000,000`) non-refundable tranche fee creates a `2,000,000` unbacked deficit. |

All six failures are eliminated by `allocateHamilton()` in `allocator.mjs`: fee-first `BigInt` gross deduction followed by Hamilton Largest-Remainder allocation with deterministic `(remainder DESC, recipientId UTF-16 ASC)` tie-breaking, proved permutation-invariant across all `4! = 24` recipient orderings.

## Pinned Knowledge Image

Built with `@knolo/box@0.1.4`, mounted over local stdio with `@knolo/mcp@0.2.6`, and exported/verified/cited with `@knolo/cli@6.2.13`. All synthetic data, zero private memory/transcripts, relative chunk paths only.

```text
packRef    canglianer-rgb/settlement-guard@1.0.0
license    Apache-2.0
image      pack/skills.v5
sha256     b84e9cb584b857eb45169bf681abc586a1e6d756994c3419d607d1d66f193ca1
stateRoot  sha256-08ebec877aac4b8ae55077a9907207192c9fd81627e710ce832114a8ad9fe543
principal  box:reader
```

## Reproduce Locally (Offline, Node.js 20+)

```bash
node audit.mjs
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run verify
```

- `node audit.mjs` runs all 6 synthetic settlement ledgers and prints each caught violation and fixed Hamilton invariant.
- `npm test` runs 8 deterministic unit tests (including exhaustive `4! = 24` permutation-invariance and 18-decimal Wei conservation).
- `npm run verify` checks the pinned `sha256` and `stateRoot`, runs `knolo verify`, runs `knolo receipt verify` and `knolo receipt cite` on all 6 caller-redacted bundles under `evidence/`, confirms exact query-to-rule bindings, and verifies **8 negative adversarial guards** (6 cross-question receipt substitution rejections, 1-byte pack tampering rejection, and forged `stateRoot` rejection).
- Open `index.html` directly in any browser (zero external network calls) to experiment with **Shuffle Recipient Order** and inspect every verified receipt.

## Disclosure & License

Licensed under **Apache-2.0** (see `LICENSE`). Prepared and verified with AI coding-agent assistance on behalf of `@canglianer-rgb` for the Knolo Open-Source Challenge (`HiveForensics-AI/knolo-core#294`, Lane 3).
