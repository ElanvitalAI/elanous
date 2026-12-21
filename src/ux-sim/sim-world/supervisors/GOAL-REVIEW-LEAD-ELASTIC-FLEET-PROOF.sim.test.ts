import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import type { SimWorldScenarioContext } from '../types.js';
import { world } from './GOAL-JUDGE-BUTLER-SHARD-ELASTIC-PROOF.js';
import { simWorldScenarios } from './GOAL-REVIEW-LEAD-ELASTIC-FLEET-PROOF.js';

test('REVIEW lead scales both stages and recovers without a host', async () => {
  const universeRoot = mkdtempSync('/tmp/review-fleet-');
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});


test('the real judge report binds registered scenes and separates physical device work', async () => {
  const root = mkdtempSync('/tmp/judge-fleet-');
  try {
    const w = world(root, 3, 0);
    for (const [id, cell] of w.cells) {
      const proof = { kind: 'sim', ref: id === 'SHARD-2' ? 'supervisors/UNKNOWN' : 'supervisors/TEST', status: 'exists' } as const;
      w.cells.set(id, { ...cell, title: id === 'SHARD-1' ? 'Real device required' : id,
        contract: { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'Receipt', security4: 'none', proof }],
          edges: [], universe: [{ id: 'U1', universe: 'test', event: 'inject', proof }] } });
    }
    const report = await w.tick({ sceneWorlds: () => new Set(['TEST']), desk: undefined });
    expect(report.fleetGoals).toEqual([{ kind: 'sim-scene', params: {
      world: 'supervisors', scene: 'TEST', cell: 'SHARD-0', pr: '43000', head: '000000000000000000000000000000000000a7f8',
    } }]);
    expect(report.deviceTopics).toEqual(['SHARD-1']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
