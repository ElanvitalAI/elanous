import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PR #62833 keeps screen loss and motion working through the real door', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-62833-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'GOAL-LAND-REPAIR-62833-PROOF', expectBaseFile: null, runId: 'land-repair-62833', stateRoot, packRoot, expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    if (!result.ok) console.error(JSON.stringify(result.scenarios, null, 2));
    expect(result.scenarios.map(s => [s.scenario, s.expected, s.actual, s.verdict])).toEqual([
      ['GOAL-LAND-REPAIR-62833-PROOF', 'green', 'pass', 'pass'],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30000); // source: #62833
