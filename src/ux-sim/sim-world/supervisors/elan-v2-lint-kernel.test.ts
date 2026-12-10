// ELAN-V2-LINT-KERNEL-1 — three seeds, both engines, through the kernel.
// U1 passes a synthetic event to the exported handler; an out-of-scope input keeps the origin/main result.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const SCENE = 'ELAN-V2-LINT-KERNEL';

test('ELAN-V2-LINT-KERNEL passes for seeds 1-3 on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-world-elan-v2-lint-'));
  const phase = process.env.ELANOUS_PHASE_OFF;
  process.env.ELANOUS_PHASE_OFF = '1';
  try {
    for (const seed of [1, 2, 3]) {
      const result = await runSimWorlds({
        worldId: 'supervisors',
        seed,
        engine: 'both',
        only: SCENE,
        stateRoot: root,
        runId: `elan-v2-lint-${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map((row) => `${row.scenario}@${row.engine}:${row.verdict}`).sort())
        .toEqual([`${SCENE}@graph:pass`, `${SCENE}@legacy:pass`]);
      expect(result.ok).toBe(true);
    }
  } finally {
    if (phase === undefined) delete process.env.ELANOUS_PHASE_OFF;
    else process.env.ELANOUS_PHASE_OFF = phase;
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
