import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runAllAudits } from '../audit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN_BOX = path.join(ROOT, 'node_modules', '@knolo', 'box', 'bin', 'knolo-box.mjs');
const BIN_CLI = path.join(ROOT, 'node_modules', '@knolo', 'cli', 'bin', 'knolo.mjs');
const BIN_MCP = path.join(ROOT, 'node_modules', '@knolo', 'mcp', 'bin', 'knolo-mcp.mjs');
const PACK_REF = 'canglianer-rgb/settlement-guard@1.0.0';

function runNode(scriptPath, args, env = process.env) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (res.status !== 0) {
    throw new Error(`Command failed (${path.basename(scriptPath)} ${args.join(' ')}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  }
  return res.stdout.trim();
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

class StdioMcpClient {
  constructor(mcpBin, configPath) {
    this.proc = spawn(process.execPath, [mcpBin, '--config', configPath], {
      cwd: ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.stderr = '';
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buf += chunk;
      let idx;
      while ((idx = this.buf.indexOf('\n')) !== -1) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      }
    });
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (c) => { this.stderr += c; });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP timeout waiting for ${method}. stderr=${this.stderr}`));
      }, 25_000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  notify(method, params = {}) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  async close() {
    this.proc.stdin.end();
    await new Promise((res) => {
      this.proc.once('exit', res);
      setTimeout(() => { this.proc.kill(); res(); }, 3000);
    });
  }
}

async function main() {
  const workHome = fs.mkdtempSync(path.join(os.tmpdir(), 'knolo-sg-home-'));
  const managedDir = path.join(workHome, 'managed-skills');
  const exportDir = path.join(workHome, 'export');
  const auditDir = path.join(workHome, 'audit');
  fs.mkdirSync(managedDir, { recursive: true });
  fs.mkdirSync(exportDir, { recursive: true });
  fs.mkdirSync(auditDir, { recursive: true });

  const env = { ...process.env, HOME: workHome, USERPROFILE: workHome };
  const boxCfg = path.join(workHome, 'box.config.json');

  console.log('1. Initializing & building Knolo V5 image with @knolo/box...');
  runNode(BIN_BOX, [
    'init',
    '--config', boxCfg,
    '--skills', path.join(ROOT, 'skills'),
    '--managed-skills', managedDir,
    '--agent', 'settlement-guard-publisher',
  ], env);

  runNode(BIN_BOX, ['build', '--config', boxCfg], env);
  const exportOut = runNode(BIN_BOX, [
    'export',
    '--config', boxCfg,
    '--out', exportDir,
    '--license', 'Apache-2.0',
  ], env);
  console.log('   knolo-box export OK:', exportOut.split('\n')[0]);

  const builtDir = path.join(workHome, '.knolo', 'box');
  const pins = JSON.parse(fs.readFileSync(path.join(builtDir, 'pins.json'), 'utf8'));
  const policyJson = fs.readFileSync(path.join(builtDir, 'policy.json'), 'utf8');
  const exportedSkillsV5 = path.join(exportDir, 'skills.v5');

  const packDir = path.join(ROOT, 'pack');
  const evidenceDir = path.join(ROOT, 'evidence');
  fs.mkdirSync(packDir, { recursive: true });
  fs.mkdirSync(evidenceDir, { recursive: true });

  const finalPackPath = path.join(packDir, 'skills.v5');
  const finalPolicyPath = path.join(packDir, 'policy.json');
  fs.copyFileSync(exportedSkillsV5, finalPackPath);
  fs.writeFileSync(finalPolicyPath, policyJson, 'utf8');

  const byteSha256 = sha256File(finalPackPath);
  const skillsPin = pins.skills || pins.scopes?.skills || Object.values(pins)[0];
  const stateRoot = skillsPin?.stateRoot;
  if (!stateRoot) throw new Error('Could not locate stateRoot in pins.json: ' + JSON.stringify(pins));

  // Verify the exported image directly with @knolo/cli
  const cliVerifyRaw = runNode(BIN_CLI, ['verify', finalPackPath], env);
  console.log('2. knolo verify OK:', { sha256: byteSha256, stateRoot, output: cliVerifyRaw.split('\n')[0] });

  // Write portable pin metadata (no local absolute paths!)
  const cleanPins = {
    packRef: PACK_REF,
    license: 'Apache-2.0',
    image: 'pack/skills.v5',
    policy: 'pack/policy.json',
    sha256: byteSha256,
    stateRoot,
    principal: 'box:reader',
    packages: {
      '@knolo/box': '0.1.4',
      '@knolo/mcp': '0.2.6',
      '@knolo/cli': '6.2.13',
    },
  };
  fs.writeFileSync(path.join(packDir, 'pins.json'), JSON.stringify(cleanPins, null, 2) + '\n', 'utf8');

  // Create runtime MCP config pointing to pack/skills.v5 + temp auditDir
  const mcpConfigPath = path.join(workHome, 'knolo-mcp.json');
  const mcpConfig = {
    agentId: 'settlement-guard-auditor',
    auditDir,
    mounts: [
      {
        id: 'settlement-guard',
        path: finalPackPath,
        policyPath: finalPolicyPath,
        agents: ['settlement-guard-auditor'],
        principal: 'box:reader',
        sha256: byteSha256,
        stateRoot,
      },
    ],
  };
  fs.writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2), 'utf8');

  console.log('3. Mounting pack/skills.v5 over stdio with @knolo/mcp...');
  const client = new StdioMcpClient(BIN_MCP, mcpConfigPath);
  const initRes = await client.request('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'settlement-guard-evidence', version: '1.0.0' },
  });
  client.notify('notifications/initialized', {});
  const statusRes = await client.request('tools/call', { name: 'knolo_status', arguments: {} });
  const verifyMcpRes = await client.request('tools/call', { name: 'knolo_verify', arguments: { imageId: 'settlement-guard' } });

  const audits = runAllAudits();
  const evidenceEntries = [];

  for (const audit of audits) {
    const existingAuditFiles = new Set(fs.readdirSync(auditDir));
    const searchRes = await client.request('tools/call', {
      name: 'knolo_search',
      arguments: { imageIds: ['settlement-guard'], query: audit.query, limit: 3 },
    });
    const textPayload = searchRes.content?.map((c) => c.text || '').join('\n') || '';
    const parsedSearch = JSON.parse(textPayload);
    const hits = parsedSearch.hits || [];
    const topHit = hits[0];
    const newAuditFiles = fs.readdirSync(auditDir).filter((f) => f.endsWith('.json') && !existingAuditFiles.has(f));
    const receiptId =
      parsedSearch.receiptId ||
      parsedSearch.receiptIds?.[0] ||
      parsedSearch.receipts?.[0]?.receiptId ||
      parsedSearch.receipts?.[0]?.id ||
      topHit?.receiptId ||
      (newAuditFiles[0] ? newAuditFiles[0].replace(/\.json$/, '') : null);
    if (!receiptId || !topHit) {
      throw new Error(`Missing receiptId or hit for ${audit.code}: keys=${Object.keys(parsedSearch).join(',')} newFiles=${newAuditFiles.join(',')} body=${textPayload.slice(0, 500)}`);
    }
    const topSource = topHit.source || topHit.meta?.source || (topHit.excerpt?.match(/^source:\s*(.+)$/m)?.[1] ?? '');
    const objectId = topHit.objectId || topHit.id;
    if (!topSource.includes(audit.expectedRuleFile) && !JSON.stringify(topHit).includes(audit.code)) {
      throw new Error(`Unexpected top hit for ${audit.code}: expected ${audit.expectedRuleFile}, got ${JSON.stringify(topHit)}`);
    }

    // Read full card via knolo_get to confirm round-trip citation content
    const getRes = await client.request('tools/call', {
      name: 'knolo_get',
      arguments: {
        imageId: 'settlement-guard',
        objectId,
        stateRoot: topHit.stateRoot || stateRoot,
      },
    });
    const getText = getRes.content?.map((c) => c.text || '').join('\n') || '';

    const bundleRel = `evidence/${audit.code.toLowerCase()}.receipt.json`;
    const bundlePath = path.join(ROOT, bundleRel);
    if (fs.existsSync(bundlePath)) fs.unlinkSync(bundlePath);

    runNode(BIN_CLI, [
      'receipt', 'export', receiptId,
      '--config', mcpConfigPath,
      '--pack-ref', PACK_REF,
      '--redact',
      '--out', bundlePath,
    ], env);

    const verifyOut = runNode(BIN_CLI, ['receipt', 'verify', bundlePath, '--pack', finalPackPath], env);
    const citeOut = runNode(BIN_CLI, ['receipt', 'cite', bundlePath, '--pack', finalPackPath], env);

    evidenceEntries.push({
      code: audit.code,
      query: audit.query,
      expectedRuleFile: audit.expectedRuleFile,
      topHitId: objectId,
      topHitSource: topSource,
      getContentPreview: getText.slice(0, 260),
      receiptId,
      bundle: bundleRel,
      verifyOutput: JSON.parse(verifyOut),
      citeOutput: citeOut,
      auditSummary: audit.summary,
    });
    console.log(`   [${audit.code}] receipt=${receiptId} -> top=${topSource || objectId} -> verified OK`);
  }

  await client.close();

  const report = {
    packRef: PACK_REF,
    license: 'Apache-2.0',
    pin: { sha256: byteSha256, stateRoot },
    mcpServer: initRes.serverInfo,
    mcpStatusOk: !statusRes.isError,
    mcpVerifyOk: !verifyMcpRes.isError,
    entries: evidenceEntries,
  };
  fs.writeFileSync(path.join(evidenceDir, 'report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
  fs.rmSync(workHome, { recursive: true, force: true });
  console.log('\n4. Saved pack/pins.json and evidence/report.json cleanly!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
