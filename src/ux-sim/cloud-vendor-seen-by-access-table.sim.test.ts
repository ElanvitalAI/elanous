import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';

test('desktop/CLOUD-VENDOR-SEEN-BY-ACCESS-TABLE', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cloud-vendor-sim-'));
  try {
    const summary = await runSimWorlds({ worldId: 'desktop', seed: 1, engine: 'legacy', only: 'CLOUD-VENDOR-SEEN-BY-ACCESS-TABLE', stateRoot: root, runId: 'cloud-vendor', expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios.map(scenario => [scenario.scenario, scenario.verdict])).toEqual([['CLOUD-VENDOR-SEEN-BY-ACCESS-TABLE', 'pass']]);
    expect(summary.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
