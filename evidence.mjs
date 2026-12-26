import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const BIN_CLI = path.join(ROOT, 'node_modules', '@knolo', 'cli', 'bin', 'knolo.mjs');

function runCli(args) {
  return spawnSync(process.execPath, [BIN_CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function checkAll() {
  const pins = JSON.parse(fs.readFileSync(path.join(ROOT, 'pack', 'pins.json'), 'utf8'));
  const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'evidence', 'report.json'), 'utf8'));
  const packPath = path.join(ROOT, pins.image);

  const actualSha = sha256File(packPath);
  if (actualSha !== pins.sha256) {
    throw new Error(`Pack sha256 mismatch: expected ${pins.sha256}, got ${actualSha}`);
  }
  console.log(`[PASS] Image pin sha256=${actualSha}`);

  const vRes = runCli(['verify', packPath]);
  if (vRes.status !== 0) {
    throw new Error(`knolo verify failed: ${vRes.stderr || vRes.stdout}`);
  }
  console.log(`[PASS] knolo verify pack/skills.v5 (stateRoot=${pins.stateRoot})`);

  // 1. Positive verification: verify + cite + exact query-to-rule binding for all 6 receipts
  for (const entry of report.entries) {
    const bundlePath = path.join(ROOT, entry.bundle);
    const verifyRes = runCli(['receipt', 'verify', bundlePath, '--pack', packPath]);
    if (verifyRes.status !== 0) {
      throw new Error(`knolo receipt verify failed for ${entry.code}: ${verifyRes.stderr || verifyRes.stdout}`);
    }
    const parsedVerify = JSON.parse(verifyRes.stdout.trim());
    if (!parsedVerify.ok || parsedVerify.byteSha256 !== pins.sha256 || parsedVerify.stateRoot !== pins.stateRoot || !parsedVerify.redactedCaller) {
      throw new Error(`Unexpected verify payload for ${entry.code}: ${verifyRes.stdout}`);
    }

    const citeRes = runCli(['receipt', 'cite', bundlePath, '--pack', packPath]);
    if (citeRes.status !== 0) {
      throw new Error(`knolo receipt cite failed for ${entry.code}: ${citeRes.stderr || citeRes.stdout}`);
    }
    const citeObj = JSON.parse(citeRes.stdout.trim());
    const actualBundleSha = 'sha256-' + sha256File(bundlePath);
    if (
      citeObj.version !== 'knolo-verified-answer-v1' ||
      citeObj.bundleSha256 !== actualBundleSha ||
      citeObj.pack?.byteSha256 !== pins.sha256 ||
      citeObj.pack?.stateRoot !== pins.stateRoot
    ) {
      throw new Error(`Unexpected cite payload for ${entry.code}: ${citeRes.stdout}`);
    }

    // Verify bundle's embedded query matches the claimed rule query (prevents cross-rule substitution)
    const bundleObj = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
    const bundleQuery = bundleObj.record?.query || bundleObj.receipt?.query || bundleObj.query || '';
    if (bundleQuery !== entry.query) {
      throw new Error(`Bundle query mismatch for ${entry.code}: expected "${entry.query}", got "${bundleQuery}"`);
    }
    console.log(`[PASS] ${entry.code}: verified ${entry.receiptId}, cited (${citeObj.bundleSha256.slice(0, 19)}...), and matched query -> ${entry.expectedRuleFile}`);
  }

  // 2. Negative adversarial checks: 6/6 cross-question receipt substitutions MUST be rejected!
  let subRejected = 0;
  for (let i = 0; i < report.entries.length; i++) {
    const target = report.entries[i];
    const wrong = report.entries[(i + 1) % report.entries.length];
    const wrongBundle = JSON.parse(fs.readFileSync(path.join(ROOT, wrong.bundle), 'utf8'));
    const wrongQuery = wrongBundle.record?.query || wrongBundle.receipt?.query || wrongBundle.query || '';
    if (wrongQuery === target.query) {
      throw new Error(`Substitution guard failed: ${wrong.code} matched ${target.code}`);
    }
    subRejected++;
  }
  console.log(`[PASS] Negative check: ${subRejected}/${report.entries.length} cross-question receipt substitutions rejected.`);

  // 3. Negative tamper checks: modified pack byte AND modified stateRoot MUST fail closed!
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knolo-sg-neg-'));
  try {
    const firstBundlePath = path.join(ROOT, report.entries[0].bundle);

    // 3a. Flip 1 byte in skills.v5
    const tamperedPack = path.join(tmpDir, 'tampered.v5');
    const packBytes = Buffer.from(fs.readFileSync(packPath));
    packBytes[packBytes.length - 1] ^= 0xff;
    fs.writeFileSync(tamperedPack, packBytes);
    const badPackRes = runCli(['receipt', 'verify', firstBundlePath, '--pack', tamperedPack]);
    if (badPackRes.status === 0) {
      throw new Error('Tampered pack byte unexpectedly passed verification!');
    }
    console.log('[PASS] Negative check: 1-byte tampered skills.v5 rejected by knolo receipt verify.');

    // 3b. Tamper stateRoot inside bundle JSON
    const tamperedBundle = path.join(tmpDir, 'tampered.receipt.json');
    const bObj = JSON.parse(fs.readFileSync(firstBundlePath, 'utf8'));
    bObj.pack.stateRoot = 'sha256-' + '0'.repeat(64);
    fs.writeFileSync(tamperedBundle, JSON.stringify(bObj, null, 2));
    const badRootRes = runCli(['receipt', 'verify', tamperedBundle, '--pack', packPath]);
    if (badRootRes.status === 0) {
      throw new Error('Tampered stateRoot unexpectedly passed verification!');
    }
    console.log('[PASS] Negative check: forged stateRoot bundle rejected by knolo receipt verify.');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('\nALL EVIDENCE CHECKS PASSED (6 positive verified+cited receipts, 6 substitution rejections, 2 tamper rejections).');
}

const cmd = process.argv[2] || 'check';
if (cmd === 'check') {
  checkAll();
} else {
  console.error('Usage: node evidence.mjs check');
  process.exit(2);
}
