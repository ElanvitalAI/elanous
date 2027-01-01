import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the independently registered screen loss details scene runs', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'lost-screen-details-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'legacy', only: 'HOST-REPORTS-LOST-SCREEN-DETAILS', expectBaseFile: null, runId: 'lost-screen-details', stateRoot, packRoot, expectFile: join(packRoot, 'sim-world-expect.json'), isolate: 'inline' });
    if (!result.ok) console.error(JSON.stringify(result.scenarios, null, 2));
    expect(result.scenarios.map(s => [s.scenario, s.expected, s.actual, s.verdict])).toEqual([
      ['HOST-REPORTS-LOST-SCREEN-DETAILS', 'green', 'pass', 'pass'],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30000); // source: #62833
