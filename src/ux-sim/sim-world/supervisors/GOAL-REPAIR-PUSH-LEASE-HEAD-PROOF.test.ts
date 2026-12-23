import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered lease-head scene passes in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-head-proof-'));
  try {
    // 75087d81b8ee (#49424): align with SimWorldRunOptions (expectBaseFile) and narrow engine literal
    const engines = ['legacy', 'graph'] as const;
    const results = [];
    for (const engine of engines) {
      const summary = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine,
        only: 'GOAL-REPAIR-PUSH-LEASE-HEAD-PROOF', stateRoot: root, runId: engine, expectBaseFile: null, isolate: 'inline' });
      results.push({ engine, ok: summary.ok, scenarios: summary.scenarios.map(s => [s.scenario, s.verdict]) });
    }
    expect(results).toEqual(engines.map(engine => ({
      engine, ok: true, scenarios: [['GOAL-REPAIR-PUSH-LEASE-HEAD-PROOF', 'pass']],
    })));
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
