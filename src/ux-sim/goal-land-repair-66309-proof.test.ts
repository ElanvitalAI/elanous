import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('app card repair proof runs in both supervisor engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'app-card-repair-proof-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-LAND-REPAIR-66309-PROOF', stateRoot: root, runId: 'app-card-repair-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: src/ux-sim/goal-main-broken-web-build-f5db222c4bb9-proof.test.ts
