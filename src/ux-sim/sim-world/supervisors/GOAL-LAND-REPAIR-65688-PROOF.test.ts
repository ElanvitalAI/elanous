import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';

test('release simulation reads the graph cut transition without a git checkout', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-65688-proof-'));
  try {
    // source: #65688 — isolated simulation slot capacity, not host measurements.
    const policy = { ...loadTscRadiusPolicy().slots, dir: join(parent, 'slots') };
    const ports = fileSlotPorts(policy, () => {}, true);
    ports.memory = () => ({ totalGb: 64, availableGb: 64 });
    ports.cores = () => 16;
    const result = await runSimKit({ ref: 'supervisors/GOAL-LAND-REPAIR-65688-PROOF', seeds: [1], engine: 'both', isolate: 'inline', parent,
      publish: () => null, sourceHead: null, typeCheckSlot: { policy, ports, waitMs: 0 }, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.verdict, result.receipt.runs.map(run => readFileSync(run.summaryPath, 'utf8')).join('\n')).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(result.receipt.runs[0]?.verdicts).toMatchObject({ legacy: 'pass', graph: 'pass' });
  } finally { rmSync(parent, { recursive: true, force: true }); }
// source: #65688
}, 30000);
