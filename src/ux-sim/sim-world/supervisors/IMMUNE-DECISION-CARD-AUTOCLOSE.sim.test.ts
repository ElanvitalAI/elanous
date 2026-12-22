import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contractSceneGaps, loadCellDoorPolicy, planCellNew, sceneRegistry } from '../../../kit/cell-door/index.js';
import { runSimKit } from '../../simkit/run.js';

test('supervisors/IMMUNE-DECISION-CARD-AUTOCLOSE through the registered SimKit entry', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'registered-immune-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/IMMUNE-DECISION-CARD-AUTOCLOSE',
      // 출처: LANDED-TEST-NOT-REGISTERED-SCENE-17 requires five seeds per cell.
      seeds: [1, 2, 3, 4, 5], engine: 'both', isolate: 'inline', parent,
      isolationDeps: { lockParent: parent, portFree: async () => true },
      publish: () => null, sourceHead: null,
    });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['IMMUNE-DECISION-CARD-AUTOCLOSE']);
    expect(result.receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 300_000); // 출처: existing SimKit receipt tests allow 300s for both engines.

test('judge contract reader rejects either missing recovery registration', () => {
  const policy = loadCellDoorPolicy();
  const registry = sceneRegistry(process.cwd(), policy);
  for (const id of ['IMMUNE-DECISION-CARD-AUTOCLOSE', 'IMMUNE-FU-RECOVERY-AUTOCLOSE-ON-LAND']) {
    // Check the exact registered refs, including the reader's bare-id fallback.
    const contract = planCellNew({ id, world: 'supervisors', claims: ['Recovery is committed once'],
      edges: ['Silent owner', 'Unrelated episode or merge'] }, policy, new Map()).contract;
    expect(contractSceneGaps(contract, registry, policy)).toEqual([]);
    const missing = new Map(registry);
    missing.delete(`supervisors/${id}`);
    missing.delete(id); // The reader also supports a bare-id fallback.
    expect(contractSceneGaps(contract, missing, policy)).toContainEqual({ ref: `supervisors/${id}`, why: 'unregistered' });
  }
});
