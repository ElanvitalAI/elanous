import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-61569-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('GOAL-LAND-REPAIR-61569-PROOF runs the real Codex start path', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-61569-proof-'));
  try {
    const policy = { ...loadTscRadiusPolicy().slots, dir: join(parent, 'slots') };
    const ports = fileSlotPorts(policy, () => {}, true);
    ports.memory = () => ({ totalGb: 64, availableGb: 64 });
    ports.cores = () => 16;
    const result = await runSimKit({ ref: 'supervisors/GOAL-LAND-REPAIR-61569-PROOF', seeds: [1], engine: 'both', isolate: 'inline', parent,
      publish: () => null, sourceHead: null, typeCheckSlot: { policy, ports, waitMs: 0 }, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.verdict, result.receipt.runs.map(run => readFileSync(run.summaryPath, 'utf8')).join('\n')).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    expect(result.receipt.runs[0]?.verdicts).toMatchObject({ legacy: 'pass', graph: 'pass' });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 30000);

test('scene isolates the Codex fixture from a real-mode host', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'land-61569-host-'));
  const previous = process.env.ELANOUS_LLM_MODE;
  process.env.ELANOUS_LLM_MODE = 'real';
  try {
    const ctx = { universeRoot: parent, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_LLM_MODE;
    else process.env.ELANOUS_LLM_MODE = previous;
    rmSync(parent, { recursive: true, force: true });
  }
}, 30000);
