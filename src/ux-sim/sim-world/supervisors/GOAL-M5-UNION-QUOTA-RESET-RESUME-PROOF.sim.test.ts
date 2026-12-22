import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './GOAL-M5-UNION-QUOTA-RESET-RESUME-PROOF.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const parent = mkdtempSync(join(tmpdir(), 'union-quota-'));
  try {
    const result = await runSimKit({ ref: `supervisors/${scene.id}`, seeds: [1], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null, isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.verdict, result.receipt.runs.map(r => readFileSync(r.summaryPath, 'utf8')).join('\n') || JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);
