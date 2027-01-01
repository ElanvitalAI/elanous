import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('landing repair preserves host role authority and policy migration', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-62518-'));
  try {
    const run = await runSimWorlds({ stateRoot: root, runId: 'land-repair-62518', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-62518-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    // Preserve the original absence check; runner diagnostics live in diffFirstLine.
    const result: Omit<typeof run, 'scenarios'> & { readonly scenarios: readonly (typeof run.scenarios[number] & { readonly diff?: unknown })[] } = run;
    expect(result.scenarios.map(row => row.diffFirstLine)).toEqual([null, null]);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict, row.diff])).toEqual([
      ['legacy', 'pass', 'pass', undefined], ['graph', 'pass', 'pass', undefined],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
