import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateHamilton,
  allocateNaiveTruncate,
  allocateHalfUp,
  allocateRunningRemainder,
  allocatePostSplitFee,
  checkPartialRefund,
  checkFloatPrecision,
} from '../allocator.mjs';
import { runAllAudits } from '../audit.mjs';

function permutations(arr) {
  if (arr.length <= 1) return [arr];
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const rest = [...arr.slice(0, i), ...arr.slice(i + 1)];
    for (const p of permutations(rest)) out.push([arr[i], ...p]);
  }
  return out;
}

test('DUST_STRANDED: naive truncate leaves +1 dust while Hamilton conserves exact gross', () => {
  const rec = [
    { id: 'worker-alpha', weight: 1n },
    { id: 'worker-beta', weight: 1n },
    { id: 'worker-gamma', weight: 1n },
  ];
  const bad = allocateNaiveTruncate({ gross: 100_000_000n, feeBps: 0n, recipients: rec });
  assert.equal(bad.delta, 1n);
  const fix = allocateHamilton({ gross: 100_000_000n, feeBps: 0n, recipients: rec });
  assert.equal(fix.delta, 0n);
  assert.equal(fix.sumPayouts + fix.fee, 100_000_000n);
  assert.deepEqual(fix.payouts, [
    { id: 'worker-alpha', amount: 33_333_334n },
    { id: 'worker-beta', amount: 33_333_333n },
    { id: 'worker-gamma', amount: 33_333_333n },
  ]);
});

test('ESCROW_OVERDRAFT: independent half-up overdraws by -1 while Hamilton conserves exact gross', () => {
  const rec = [
    { id: 'worker-alpha', weight: 1n },
    { id: 'worker-beta', weight: 1n },
    { id: 'worker-gamma', weight: 1n },
  ];
  const bad = allocateHalfUp({ gross: 100_000_001n, feeBps: 0n, recipients: rec });
  assert.equal(bad.delta, -1n);
  const fix = allocateHamilton({ gross: 100_000_001n, feeBps: 0n, recipients: rec });
  assert.equal(fix.delta, 0n);
  assert.equal(fix.sumPayouts, 100_000_001n);
});

test('ORDER_DRIFT: running remainder flips payouts across permutations while Hamilton is invariant over all 24 permutations', () => {
  const rec3 = [
    { id: 'worker-alpha', weight: 1n },
    { id: 'worker-beta', weight: 1n },
    { id: 'worker-gamma', weight: 1n },
  ];
  const fwd = allocateRunningRemainder({ gross: 100_000_000n, recipients: rec3 });
  const rev = allocateRunningRemainder({ gross: 100_000_000n, recipients: [...rec3].reverse() });
  assert.equal(fwd.delta, 0n);
  assert.equal(rev.delta, 0n);
  assert.notEqual(fwd.digest, rev.digest);

  const rec4 = [
    { id: 'ops-a', weight: 1n },
    { id: 'ops-b', weight: 2n },
    { id: 'ops-c', weight: 2n },
    { id: 'ops-d', weight: 4n },
  ];
  const allPerms = permutations(rec4);
  assert.equal(allPerms.length, 24);
  const baseline = allocateHamilton({ gross: 1_000_000_007n, feeBps: 275n, recipients: allPerms[0] });
  assert.equal(baseline.delta, 0n);
  for (const perm of allPerms) {
    const res = allocateHamilton({ gross: 1_000_000_007n, feeBps: 275n, recipients: perm });
    assert.equal(res.delta, 0n);
    assert.equal(res.digest, baseline.digest);
    assert.deepEqual(res.payouts, baseline.payouts);
  }
});

test('FLOAT_DRIFT: catches 1.005*100 IEEE-754 binary rounding and 18-decimal Wei precision loss', () => {
  const r = checkFloatPrecision({
    decimalAmountStr: '1.005',
    scaleDigits: 2,
    weiAmountStr: '1234567890123456789',
    feeBps: 250,
  });
  assert.equal(r.floatRounded, 100n);
  assert.equal(r.exactHalfUp, 101n);
  assert.equal(r.halfCentDrift, 1n);
  assert.notEqual(r.weiFeeDrift, 0n);

  // Confirm Hamilton handles huge 18-decimal Wei batches (> 2^64) with zero drift
  const weiBatch = allocateHamilton({
    gross: 123_456_789_012_345_678_901_234n,
    feeBps: 250n,
    recipients: [
      { id: 'validator-1', weight: 3n },
      { id: 'validator-2', weight: 5n },
      { id: 'validator-3', weight: 11n },
    ],
  });
  assert.equal(weiBatch.delta, 0n);
  assert.equal(weiBatch.sumPayouts + weiBatch.fee, 123_456_789_012_345_678_901_234n);
});

test('FEE_ORDER_MISMATCH: per-line post-split fee drifts by +2 micro-USDC vs contract fee', () => {
  const rec = [
    { id: 'worker-alpha', weight: 1n },
    { id: 'worker-beta', weight: 1n },
    { id: 'worker-gamma', weight: 1n },
  ];
  const bad = allocatePostSplitFee({ gross: 10_000_000n, feeBps: 275n, recipients: rec });
  assert.equal(bad.contractGrossFee, 275_000n);
  assert.equal(bad.sumLineFees, 274_998n);
  assert.equal(bad.feeDrift, 2n);
  assert.equal(bad.deltaVsContractFee, -2n);

  const fix = allocateHamilton({ gross: 10_000_000n, feeBps: 275n, recipients: rec });
  assert.equal(fix.fee, 275_000n);
  assert.equal(fix.delta, 0n);
});

test('PARTIAL_REFUND_LEAK: naive refund omits non-refundable tranche fee', () => {
  const check = checkPartialRefund({
    gross: 100_000_000n,
    released: 40_000_000n,
    feeBps: 500n,
    naiveRefund: 60_000_000n,
  });
  assert.equal(check.releasedFee, 2_000_000n);
  assert.equal(check.maxSafeRefund, 58_000_000n);
  assert.equal(check.unbackedDeficit, 2_000_000n);
  assert.equal(check.conserved, false);

  const safe = checkPartialRefund({
    gross: 100_000_000n,
    released: 40_000_000n,
    feeBps: 500n,
    naiveRefund: 58_000_000n,
  });
  assert.equal(safe.conserved, true);
  assert.equal(safe.unbackedDeficit, 0n);
});

test('input validation rejects negative gross, out-of-range feeBps, non-positive weights, and duplicate ids', () => {
  assert.throws(() => allocateHamilton({ gross: -1n, recipients: [{ id: 'a', weight: 1n }] }), RangeError);
  assert.throws(() => allocateHamilton({ gross: 100n, feeBps: 10001n, recipients: [{ id: 'a', weight: 1n }] }), RangeError);
  assert.throws(() => allocateHamilton({ gross: 100n, recipients: [{ id: 'a', weight: 0n }] }), RangeError);
  assert.throws(() => allocateHamilton({ gross: 100n, recipients: [{ id: 'a', weight: 1n }, { id: 'a', weight: 2n }] }), RangeError);
});

test('runAllAudits flags all 6 synthetic settlement bugs cleanly', () => {
  const audits = runAllAudits();
  assert.equal(audits.length, 6);
  for (const item of audits) {
    assert.equal(item.violated, true, `expected ${item.code} to trigger`);
  }
});
