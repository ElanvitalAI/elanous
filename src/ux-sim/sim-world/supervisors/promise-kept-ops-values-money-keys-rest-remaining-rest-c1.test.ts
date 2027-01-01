import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';

test('repaired expectation and both 12-23 scenes load through the real registries', () => {
  const worlds = join(import.meta.dir, '../../worlds');
  const table = readSimWorldExpectTable(join(worlds, 'sim-world-expect.json'));
  expect(table.entries['supervisors/PROMISE-KEPT-OPS-VALUES-MONEY-KEYS-REST-REMAINING-REST-C1']).toEqual({
    expect: 'red',
    reason: 'Acceptance probe: the local ledger reader currently ignores invalid snapshots; a real remote-reader fixture and signed-row migration remain outstanding.',
    redReason: 'invalid snapshot must fail closed',
  });
  expect(sceneModule('supervisors', 'GOAL-LAND-REPAIR-48952-PROOF')).toBe('src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-48952-PROOF.ts');
  expect(sceneModule('supervisors', 'GOAL-REPAIR-48544-PROOF')).toBe('src/ux-sim/sim-world/supervisors/GOAL-REPAIR-48544-PROOF.ts');
});

test('money snapshot scene records all accepted invalid snapshots without masking the red verdict', async () => {
  const root = mkdtempSync(join(tmpdir(), 'money-c1-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'legacy',
      only: 'PROMISE-KEPT-OPS-VALUES-MONEY-KEYS-REST-REMAINING-REST-C1',
      stateRoot: root, runId: 'money-c1', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios).toHaveLength(1);
    const row = result.scenarios[0]!;
    expect([row.expected, row.actual, row.verdict, row.observedReason]).toEqual([
      'red', 'fail', 'xfail', 'invalid snapshot must fail closed',
    ]);
    const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events.filter(event => event.kind === 'money-c1-invalid-snapshot-accepted').map(event => event.data.state))
      .toEqual(['stale', 'edited', 'absent']);
    expect(events.some(event => event.kind === 'money-c1')).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
