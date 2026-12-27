import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/OPEN-FINDINGS-CLOSED-GH-BYPASS-GAP-WATCH.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'OPEN-FINDINGS-CLOSED-GH-BYPASS-GAP-WATCH';
const modulePath = 'src/ux-sim/sim-world/supervisors/OPEN-FINDINGS-CLOSED-GH-BYPASS-GAP-WATCH.ts';

test('open GH bypass findings scene is registered and green on both engines with two seeds', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  const root = mkdtempSync(join(tmpdir(), 'open-gh-bypass-gap-watch-'));
  try {
    for (const seed of [1, 2]) {
      const result = await runSimWorlds({ stateRoot: join(root, String(seed)), runId: `open-findings-${seed}`, worldId: 'supervisors', only: id, seed, engine: 'both', isolate: 'inline', expectBaseFile: null });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
        ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

// Keep the registration contract close to the scene: the pack and expectation
// files are the only world-level wiring for this finding repair.
test('scene module path remains the shipped entry point', () => {
  expect(readFileSync(modulePath, 'utf8')).toContain("id: 'OPEN-FINDINGS-CLOSED-GH-BYPASS-GAP-WATCH'");
});
