import { expect, test } from 'bun:test';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

test('AGY-POOL-PAYER-SPLIT: real relay/mix/supply entry and four edge scenes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-pools-'));
  try {
    copyFileSync('src/ux-sim/worlds/packs/ops/agy-pool-payer-split.yaml', join(root, 'sim-world-ops.yaml'));
    const entries = ['ops/agy-pool-payer-split', 'supervisors/agy-pool-payer-split-v2'].map(p => JSON.parse(readFileSync(`src/ux-sim/worlds/expect/${p}.json`, 'utf8')).entries);
    writeFileSync(join(root, 'sim-world-expect.json'), JSON.stringify({ schema: 1, entries: Object.assign({}, ...entries) }));
    copyFileSync('src/ux-sim/worlds/packs/supervisors/agy-pool-payer-split-v2.yaml', join(root, 'sim-world-supervisors.yaml'));
    const result = await runSimWorlds({ worldId: 'ops', seed: 1, engine: 'legacy',
      only: null, packRoot: root, stateRoot: root, runId: 'pool-proof', expectBaseFile: null, isolate: 'inline' });
    const supervisors = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy',
      only: null, packRoot: root, stateRoot: root, runId: 'pool-v2', expectBaseFile: null, isolate: 'inline' });
    expect(supervisors.scenarios.map(r => [r.verdict, r.diffFirstLine])).toEqual([['pass', null], ['pass', null]]);
    expect(result.scenarios.length).toBe(5);
    expect(result.scenarios.map(r => [r.scenario, r.verdict, r.diffFirstLine])).toEqual(
      ['PROOF', 'QUOTA', 'PARTIAL', 'BOTH', 'UNMAPPED'].map(id => [`GOAL-AGY-POOL-PAYER-SPLIT-${id}`, 'pass', null]));
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
