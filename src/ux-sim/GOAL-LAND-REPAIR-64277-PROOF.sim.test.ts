import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { scanDaemonPortSource } from '../../scripts/ci-daemon-port-gate.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('proof scene does not introduce a daemon port literal', () => {
  const source = readFileSync(join(import.meta.dir, 'sim-world/supervisors/goal-land-repair-64277-proof.ts'), 'utf8');
  expect(scanDaemonPortSource(source)).toEqual([]);
});

test('remote hand KPI works in both supervisor engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-64277-'));
  try {
    const only = 'GOAL-LAND-REPAIR-64277-PROOF';
    const result = await runSimWorlds({ stateRoot: root, runId: only, worldId: 'supervisors', only, seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: #64277
