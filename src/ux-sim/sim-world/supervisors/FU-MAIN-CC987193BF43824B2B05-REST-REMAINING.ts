import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pregateEvidenceDir, pregateLaneDir, readPregateReceipt, writePregateReceipt } from '../../../kit/receipt/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const test = spawnSync(process.execPath, ['test', 'src/kit/receipt/index.test.ts', '-t', 'source-copy ratchet'], { cwd: repo, encoding: 'utf8', timeout: 30000 });
  const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
  if (test.status !== 0 || !/\b1 pass\b/u.test(output) || !/\b0 fail\b/u.test(output)) {
    return { ok: false, reason: 'receipt-ratchet-not-green', diff: output };
  }
  const root = mkdtempSync(join(tmpdir(), 'receipt-scene-'));
  try {
    const green = pregateLaneDir('PREGATE-GREEN', root);
    const red = pregateLaneDir('PREGATE-RED', root);
    const dir = join(green, '17-synthetic-host');
    writePregateReceipt(dir, { pr: 17, head: 'synthetic-head', status: 'PASS' });
    const checks = {
      evidence: pregateEvidenceDir(root) === join(root, 'RES', 'evidence'),
      green: green === join(root, 'RES', 'evidence', 'PREGATE-GREEN'),
      red: red === join(root, 'RES', 'evidence', 'PREGATE-RED'),
      receipt: readPregateReceipt(dir, { expectedPr: 17 })?.head === 'synthetic-head',
      mismatchedPr: readPregateReceipt(dir, { expectedPr: 18 }) === null,
    };
    if (!Object.values(checks).every(Boolean)) return { ok: false, reason: 'receipt-path-or-reader-regression', diff: JSON.stringify(checks) };
    ctx.recorder.event('receipt-ratchet', checks);
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'FU-MAIN-CC987193BF43824B2B05-REST-REMAINING',
  title: 'Receipt path consolidation and synthetic receipt parity',
  run,
}];
