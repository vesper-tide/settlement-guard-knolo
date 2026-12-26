# Rule 04 — FLOAT_DRIFT: IEEE-754 Floating-Point Scaling and Wei Precision Loss

**Failure code:** `FLOAT_DRIFT`
**Keywords:** IEEE 754 float precision drift, BigInt, Wei, MAX_SAFE_INTEGER, binary rounding

## Problem
Using JavaScript IEEE-754 `Number` for currency scaling or basis-point fee arithmetic fails in two distinct ways:
1. Decimal values like `1.005` cannot be represented exactly in binary64 (`1.005 * 100 === 100.49999999999999`), causing `Math.round(1.005 * 100)` to return `100` instead of `101`.
2. 18-decimal EVM Wei amounts exceed `Number.MAX_SAFE_INTEGER` (`9,007,199,254,740,991`, roughly `0.009 ETH`), silently corrupting lower bits before fee division.

## Counterexample
- Scaling `"1.005"` to 2 decimal cents via `Math.round(Number("1.005") * 100)` yields `100` instead of exact `101` (1-cent loss).
- Computing a `250 bps` (`2.5%`) fee on `1,234,567,890,123,456,789` Wei via `Number` drifts from exact `BigInt` `(amount * 250n) / 10000n` by non-zero Wei.

## Required Fix
Parse decimal inputs directly as exact base-10 strings into `BigInt` atomic units and perform all fee and pro-rata multiplications and integer divisions strictly in `BigInt`.
