import { expect, test } from 'bun:test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';

test('AGY-RELAY-QUOTA-LEGACY-MARKER-MIGRATE: real quota read/write entry and three edge scenes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-pools-'));
  try {
    copyFileSync('src/ux-sim/worlds/packs/supervisors/agy-relay-quota-legacy-marker-migrate.yaml', join(root, 'sim-world-supervisors.yaml'));
    copyFileSync('src/ux-sim/worlds/expect/supervisors/agy-relay-quota-legacy-marker-migrate.json', join(root, 'sim-world-expect.json'));
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy',
      only: null, packRoot: root, stateRoot: root, runId: 'pool-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.length).toBe(4);
    expect(result.scenarios.map(r => [r.scenario, r.verdict, r.diffFirstLine])).toEqual(
      ['PROOF', 'EMPTY', 'REPLAY', 'WRITE'].map(id => [`GOAL-AGY-RELAY-QUOTA-LEGACY-MARKER-MIGRATE-${id}`, 'pass', null]));
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
