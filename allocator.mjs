import crypto from 'node:crypto';

export function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Deterministic BigInt fee + Hamilton Largest-Remainder allocation.
 * Guarantees:
 *   1. Exact integer conservation: sum(payouts) + fee === gross
 *   2. Zero overdraft and zero stranded atomic dust
 *   3. 100% permutation invariance (recipient input order cannot shift payouts)
 *   4. Arbitrary precision (safe for 6-decimal USDC and 18-decimal Wei)
 */
export function allocateHamilton({ gross, feeBps = 0n, recipients }) {
  const G = BigInt(gross);
  const bps = BigInt(feeBps);
  if (G < 0n) throw new RangeError('gross must be non-negative');
  if (bps < 0n || bps > 10000n) throw new RangeError('feeBps must be in [0, 10000]');
  if (!Array.isArray(recipients) || recipients.length === 0) {
    throw new RangeError('recipients must be non-empty');
  }

  // Canonicalize recipients by recipientId (UTF-16 code units) before allocation
  const canonical = recipients.map((r) => ({
    id: String(r.id),
    weight: BigInt(r.weight),
  }));
  const seen = new Set();
  let totalWeight = 0n;
  for (const r of canonical) {
    if (r.weight <= 0n) throw new RangeError(`weight for ${r.id} must be > 0`);
    if (seen.has(r.id)) throw new RangeError(`duplicate recipient id: ${r.id}`);
    seen.add(r.id);
    totalWeight += r.weight;
  }

  // Fee-first basis on gross (exact integer floor)
  const fee = (G * bps) / 10000n;
  const distributable = G - fee;

  const provisional = canonical.map((r) => {
    const numerator = distributable * r.weight;
    const base = numerator / totalWeight;
    const remainder = numerator % totalWeight;
    return { id: r.id, weight: r.weight, base, remainder };
  });

  let allocated = 0n;
  for (const item of provisional) allocated += item.base;
  let leftover = distributable - allocated;

  // Deterministic largest-remainder sort: remainder DESC, id ASC (code units)
  const ranked = [...provisional].sort((a, b) => {
    if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
    return compareCodeUnits(a.id, b.id);
  });

  const bonusById = new Map();
  for (let i = 0; i < ranked.length && leftover > 0n; i++) {
    bonusById.set(ranked[i].id, 1n);
    leftover -= 1n;
  }

  const payouts = [...provisional]
    .sort((a, b) => compareCodeUnits(a.id, b.id))
    .map((item) => ({
      id: item.id,
      amount: item.base + (bonusById.get(item.id) ?? 0n),
    }));

  const sumPayouts = payouts.reduce((acc, p) => acc + p.amount, 0n);
  const digest = settlementDigest({ gross: G, fee, payouts });

  return {
    strategy: 'hamilton-largest-remainder',
    gross: G,
    fee,
    distributable,
    payouts,
    sumPayouts,
    delta: G - (sumPayouts + fee),
    digest,
  };
}

/** Naive per-line floor truncation: leaves stranded dust in escrow. */
export function allocateNaiveTruncate({ gross, feeBps = 0n, recipients }) {
  const G = BigInt(gross);
  const bps = BigInt(feeBps);
  const fee = (G * bps) / 10000n;
  const distributable = G - fee;
  const totalWeight = recipients.reduce((s, r) => s + BigInt(r.weight), 0n);
  const payouts = recipients.map((r) => ({
    id: String(r.id),
    amount: (distributable * BigInt(r.weight)) / totalWeight,
  }));
  const sumPayouts = payouts.reduce((s, p) => s + p.amount, 0n);
  return {
    strategy: 'naive-truncate',
    gross: G,
    fee,
    distributable,
    payouts,
    sumPayouts,
    delta: G - (sumPayouts + fee),
    digest: settlementDigest({ gross: G, fee, payouts }),
  };
}

/** Independent per-line half-up rounding: can overdraw escrow by +1/+2 atomic units. */
export function allocateHalfUp({ gross, feeBps = 0n, recipients }) {
  const G = BigInt(gross);
  const bps = BigInt(feeBps);
  const fee = (G * bps) / 10000n;
  const distributable = G - fee;
  const totalWeight = recipients.reduce((s, r) => s + BigInt(r.weight), 0n);
  const half = totalWeight / 2n;
  const payouts = recipients.map((r) => ({
    id: String(r.id),
    amount: (distributable * BigInt(r.weight) + half) / totalWeight,
  }));
  const sumPayouts = payouts.reduce((s, p) => s + p.amount, 0n);
  return {
    strategy: 'per-line-half-up',
    gross: G,
    fee,
    distributable,
    payouts,
    sumPayouts,
    delta: G - (sumPayouts + fee),
    digest: settlementDigest({ gross: G, fee, payouts }),
  };
}

/** Running-remainder (penny accumulation): sums to gross, but silently shifts payouts when recipient order changes. */
export function allocateRunningRemainder({ gross, feeBps = 0n, recipients }) {
  const G = BigInt(gross);
  const bps = BigInt(feeBps);
  const fee = (G * bps) / 10000n;
  const distributable = G - fee;
  const totalWeight = recipients.reduce((s, r) => s + BigInt(r.weight), 0n);
  let carry = 0n;
  const payouts = recipients.map((r) => {
    const num = distributable * BigInt(r.weight) + carry;
    const amt = num / totalWeight;
    carry = num % totalWeight;
    return { id: String(r.id), amount: amt };
  });
  // If carry remains due to exact rounding edge, flush to last recipient
  if (carry > 0n && payouts.length > 0) {
    const sumNow = payouts.reduce((s, p) => s + p.amount, 0n);
    payouts[payouts.length - 1].amount += distributable - sumNow;
  }
  const sumPayouts = payouts.reduce((s, p) => s + p.amount, 0n);
  return {
    strategy: 'running-remainder',
    gross: G,
    fee,
    distributable,
    payouts,
    sumPayouts,
    delta: G - (sumPayouts + fee),
    digest: settlementDigest({ gross: G, fee, payouts }),
  };
}

/** Per-recipient fee deduction after split (causes sum-of-fees drift vs contract-level gross fee). */
export function allocatePostSplitFee({ gross, feeBps = 0n, recipients }) {
  const G = BigInt(gross);
  const bps = BigInt(feeBps);
  const contractGrossFee = (G * bps) / 10000n;
  const grossSplit = allocateHamilton({ gross: G, feeBps: 0n, recipients });
  let sumLineFees = 0n;
  const payouts = grossSplit.payouts.map((p) => {
    const lineFee = (p.amount * bps) / 10000n;
    sumLineFees += lineFee;
    return { id: p.id, amount: p.amount - lineFee, lineFee };
  });
  const sumPayouts = payouts.reduce((s, p) => s + p.amount, 0n);
  return {
    strategy: 'post-split-line-fee',
    gross: G,
    contractGrossFee,
    sumLineFees,
    feeDrift: contractGrossFee - sumLineFees,
    payouts,
    sumPayouts,
    deltaVsContractFee: G - (sumPayouts + contractGrossFee),
  };
}

/** Check partial release + refund conservation when fee on released tranche is non-refundable. */
export function checkPartialRefund({ gross, released, feeBps, naiveRefund }) {
  const G = BigInt(gross);
  const R = BigInt(released);
  const bps = BigInt(feeBps);
  const releasedFee = (R * bps) / 10000n;
  const maxSafeRefund = G - R - releasedFee;
  const proposed = BigInt(naiveRefund);
  return {
    gross: G,
    released: R,
    releasedFee,
    maxSafeRefund,
    proposedRefund: proposed,
    unbackedDeficit: proposed > maxSafeRefund ? proposed - maxSafeRefund : 0n,
    conserved: proposed <= maxSafeRefund && R + releasedFee + proposed <= G,
  };
}

/** IEEE-754 float vs exact BigInt comparison for decimal scaling and 18-decimal Wei. */
export function checkFloatPrecision({ decimalAmountStr, scaleDigits, weiAmountStr, feeBps }) {
  // 1. Classic IEEE-754 half-cent trap (e.g. "1.005" * 100 -> 100.49999999999999 -> Math.round = 100 instead of 101)
  const scale = 10 ** scaleDigits;
  const floatScaledRaw = Number(decimalAmountStr) * scale;
  const floatRounded = Math.round(floatScaledRaw);
  const [whole, frac = ''] = decimalAmountStr.split('.');
  const padded = (frac + '0'.repeat(scaleDigits + 1)).slice(0, scaleDigits + 1);
  const exactHalfUp =
    BigInt(whole) * 10n ** BigInt(scaleDigits) +
    BigInt(padded.slice(0, scaleDigits)) +
    (Number(padded[scaleDigits]) >= 5 ? 1n : 0n);

  // 2. 18-decimal Wei precision loss beyond Number.MAX_SAFE_INTEGER (2^53 - 1)
  const weiBig = BigInt(weiAmountStr);
  const bps = BigInt(feeBps);
  const exactWeiFee = (weiBig * bps) / 10000n;
  const floatWeiFee = BigInt(Math.floor((Number(weiAmountStr) * Number(feeBps)) / 10000));

  return {
    decimalAmountStr,
    floatScaledRaw,
    floatRounded: BigInt(floatRounded),
    exactHalfUp,
    halfCentDrift: exactHalfUp - BigInt(floatRounded),
    weiAmountStr,
    exactWeiFee,
    floatWeiFee,
    weiFeeDrift: exactWeiFee - floatWeiFee,
  };
}

export function settlementDigest({ gross, fee, payouts }) {
  const canonicalPayouts = [...payouts]
    .sort((a, b) => compareCodeUnits(a.id, b.id))
    .map((p) => `${p.id}:${BigInt(p.amount).toString()}`);
  const payload = `settlement-guard-v1|gross=${BigInt(gross)}|fee=${BigInt(fee)}|payouts=${canonicalPayouts.join(',')}`;
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}
