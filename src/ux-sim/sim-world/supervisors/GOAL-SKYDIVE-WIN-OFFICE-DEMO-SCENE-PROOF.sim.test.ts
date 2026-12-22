import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './GOAL-SKYDIVE-WIN-OFFICE-DEMO-SCENE-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const parent = mkdtempSync(join(tmpdir(), 'office-demo-'));
  try {
    const result = await runSimKit({ ref: `supervisors/${scene.id}`, seeds: [1],
      engine: 'graph', isolate: 'inline', parent, publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.graphStatus).toBe('done');
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
