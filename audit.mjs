import {
  allocateHamilton,
  allocateNaiveTruncate,
  allocateHalfUp,
  allocateRunningRemainder,
  allocatePostSplitFee,
  checkPartialRefund,
  checkFloatPrecision,
} from './allocator.mjs';

export function runAllAudits() {
  const equalThree = [
    { id: 'worker-alpha', weight: 1n },
    { id: 'worker-beta', weight: 1n },
    { id: 'worker-gamma', weight: 1n },
  ];
  const equalThreeReversed = [...equalThree].reverse();

  // Case 1: DUST_STRANDED — 100.000000 USDC (100_000_000 micro-USDC) / 3
  const c1Bad = allocateNaiveTruncate({ gross: 100_000_000n, feeBps: 0n, recipients: equalThree });
  const c1Fix = allocateHamilton({ gross: 100_000_000n, feeBps: 0n, recipients: equalThree });

  // Case 2: ESCROW_OVERDRAFT — 100_000_001 micro-USDC split 3 ways (each gets 33_333_333.666... -> half-up rounds all 3 up -> +1 overdraft)
  const c2Bad = allocateHalfUp({ gross: 100_000_001n, feeBps: 0n, recipients: equalThree });
  const c2Fix = allocateHamilton({ gross: 100_000_001n, feeBps: 0n, recipients: equalThree });

  // Case 3: ORDER_DRIFT — 100_000_000 split 3 ways with running remainder balances total (delta=0),
  //         but reversing recipient order silently shifts +1 atomic unit from worker-gamma to worker-alpha!
  const c3Forward = allocateRunningRemainder({ gross: 100_000_000n, feeBps: 0n, recipients: equalThree });
  const c3Reverse = allocateRunningRemainder({ gross: 100_000_000n, feeBps: 0n, recipients: equalThreeReversed });
  const c3FixForward = allocateHamilton({ gross: 100_000_000n, feeBps: 0n, recipients: equalThree });
  const c3FixReverse = allocateHamilton({ gross: 100_000_000n, feeBps: 0n, recipients: equalThreeReversed });

  // Case 4: FLOAT_DRIFT — 1.005 * 100 IEEE-754 trap + 18-decimal Wei precision loss > 2^53 - 1
  const c4 = checkFloatPrecision({
    decimalAmountStr: '1.005',
    scaleDigits: 2,
    weiAmountStr: '1234567890123456789', // ~1.2345 ETH in Wei
    feeBps: 250,
  });

  // Case 5: FEE_ORDER_MISMATCH — 10_000_000 micro-USDC with 275 bps (2.75%) fee across 3 workers
  //         Contract gross fee = 275_000; per-line floor fees sum to 91_666 * 3 = 274_998 (drift = +2)
  const c5 = allocatePostSplitFee({ gross: 10_000_000n, feeBps: 275n, recipients: equalThree });
  const c5Fix = allocateHamilton({ gross: 10_000_000n, feeBps: 275n, recipients: equalThree });

  // Case 6: PARTIAL_REFUND_LEAK — 100_000_000 gross, 40_000_000 released, 500 bps (5%) non-refundable fee on released tranche
  const c6 = checkPartialRefund({
    gross: 100_000_000n,
    released: 40_000_000n,
    feeBps: 500n,
    naiveRefund: 60_000_000n, // naive gross - released ignores 2_000_000 fee!
  });

  return [
    {
      code: 'DUST_STRANDED',
      query: 'stranded dust truncation escrow conservation',
      expectedRuleFile: 'dust-stranded/SKILL.md',
      violated: c1Bad.delta !== 0n,
      summary: `Naive floor leaves ${c1Bad.delta} atomic unit stranded (${c1Bad.sumPayouts} vs ${c1Bad.gross}); Hamilton balances delta=${c1Fix.delta}.`,
      bad: serializeBigInt(c1Bad),
      fixed: serializeBigInt(c1Fix),
    },
    {
      code: 'ESCROW_OVERDRAFT',
      query: 'escrow overdraft per-line half-up rounding revert',
      expectedRuleFile: 'escrow-overdraft/SKILL.md',
      violated: c2Bad.delta < 0n,
      summary: `Independent half-up overdraws by ${-c2Bad.delta} atomic unit (${c2Bad.sumPayouts} vs ${c2Bad.gross}); Hamilton balances delta=${c2Fix.delta}.`,
      bad: serializeBigInt(c2Bad),
      fixed: serializeBigInt(c2Fix),
    },
    {
      code: 'ORDER_DRIFT',
      query: 'running remainder permutation order drift digest',
      expectedRuleFile: 'order-drift/SKILL.md',
      violated: c3Forward.delta === 0n && c3Reverse.delta === 0n && c3Forward.digest !== c3Reverse.digest,
      summary: `Running remainder passes total check (delta=0) in both orders but flips payout digest (${c3Forward.digest.slice(0, 12)} vs ${c3Reverse.digest.slice(0, 12)}); Hamilton is permutation-invariant (${c3FixForward.digest === c3FixReverse.digest}).`,
      bad: { forward: serializeBigInt(c3Forward), reverse: serializeBigInt(c3Reverse) },
      fixed: { forward: serializeBigInt(c3FixForward), reverse: serializeBigInt(c3FixReverse) },
    },
    {
      code: 'FLOAT_DRIFT',
      query: 'IEEE 754 float precision drift BigInt Wei',
      expectedRuleFile: 'float-drift/SKILL.md',
      violated: c4.halfCentDrift !== 0n && c4.weiFeeDrift !== 0n,
      summary: `Float loses ${c4.halfCentDrift} cent on 1.005*100 (${c4.floatScaledRaw}) and drifts ${c4.weiFeeDrift} Wei on 18-decimal fee calculation.`,
      bad: serializeBigInt(c4),
      fixed: { exactHalfUp: c4.exactHalfUp.toString(), exactWeiFee: c4.exactWeiFee.toString() },
    },
    {
      code: 'FEE_ORDER_MISMATCH',
      query: 'post-split line fee basis mismatch contract fee',
      expectedRuleFile: 'fee-order-mismatch/SKILL.md',
      violated: c5.feeDrift !== 0n,
      summary: `Per-line post-split fee sums to ${c5.sumLineFees} vs contract gross fee ${c5.contractGrossFee} (drift=${c5.feeDrift}); fee-first Hamilton has delta=${c5Fix.delta}.`,
      bad: serializeBigInt(c5),
      fixed: serializeBigInt(c5Fix),
    },
    {
      code: 'PARTIAL_REFUND_LEAK',
      query: 'partial release refund non-refundable fee deficit',
      expectedRuleFile: 'partial-refund-leak/SKILL.md',
      violated: !c6.conserved && c6.unbackedDeficit > 0n,
      summary: `Naive refund ${c6.proposedRefund} omits ${c6.releasedFee} non-refundable tranche fee, creating ${c6.unbackedDeficit} unbacked deficit (max safe refund=${c6.maxSafeRefund}).`,
      bad: serializeBigInt(c6),
      fixed: { maxSafeRefund: c6.maxSafeRefund.toString(), releasedFee: c6.releasedFee.toString() },
    },
  ];
}

function serializeBigInt(obj) {
  return JSON.parse(
    JSON.stringify(obj, (_, v) => (typeof v === 'bigint' ? v.toString() : v))
  );
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('audit.mjs')) {
  const results = runAllAudits();
  console.log('=== Settlement Guard Deterministic Audit (6 Synthetic Ledgers) ===');
  for (const r of results) {
    console.log(`[${r.violated ? 'CAUGHT' : 'CLEAN'}] ${r.code}: ${r.summary}`);
  }
  const allCaught = results.every((r) => r.violated);
  console.log(`\nSummary: ${results.filter((r) => r.violated).length}/${results.length} settlement invariants diagnosed and fixed cleanly.`);
  if (!allCaught) process.exit(1);
}
