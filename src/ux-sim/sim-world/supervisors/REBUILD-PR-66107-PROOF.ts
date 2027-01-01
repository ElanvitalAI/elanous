import { strict as assert } from 'node:assert';
import { sweepWorkspaceGc, type GcPolicy, type WorkspaceGcPort, type WorkspaceRow } from '../../../worker/capsule-workspace-gc.js';
import { simWorldScenarios as keptCopies } from '../worker/KEPT-COPIES-REALLY-GO.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-66107-PROOF',
  title: 'Ended owners no longer explain retained failed copies',
  async run(ctx) {
    const policy: GcPolicy = { yellow: 10, red: 0, grace: 0, ttl: 100, quota: 0, evictionOrder: ['autopsy', 'harvested', 'snapshot'] };
    const check = (changes: Partial<WorkspaceRow>, failed: GcPolicy['failed'], now = 100) => {
      let row: WorkspaceRow = { path: '/copy', kind: 'autopsy', state: 'dead', ownerAlive: false, changedAt: 0, bytes: 0, upperBytes: 0, mounts: [], ...changes };
      let removed = false;
      const port: WorkspaceGcPort = {
        exclusive: fn => fn(), rows: () => [row], folders: () => [], freeBytes: () => 0,
        put: r => { row = { ...r }; }, salvage: () => {}, unmount: () => {}, remove: () => { removed = true; },
        refusal: () => {}, prescription: () => {}, observe: () => {},
      };
      sweepWorkspaceGc(port, { ...policy, failed }, now);
      return { reason: row.keepReason, removed };
    };
    const asked = { afterMs: 100, at: new Map<string, string | null>([['/copy', null]]) };
    for (const failed of [undefined, asked, { at: asked.at }]) {
      for (const reason of ['owner-running', 'owner-unknown', undefined]) {
        assert.deepEqual(check({ keepReason: reason }, failed), { reason: 'failed-copy-to-look-at', removed: false });
      }
      assert.deepEqual(check({ keepReason: 'removal-refused: unsaved' }, failed), { reason: 'removal-refused: unsaved', removed: false });
      assert.deepEqual(check({ ownerAlive: true, keepReason: 'owner-unknown' }, failed), { reason: 'owner-running', removed: false });
      assert.deepEqual(check({ ownerAlive: null, keepReason: 'owner-running' }, failed), { reason: 'owner-unknown', removed: false });
      assert.deepEqual(check({ state: 'live', ownerAlive: false }, failed), { reason: 'owner-running', removed: false });
      assert.equal(check({ keepReason: 'owner-running' }, failed, 101).removed, true);
    }
    assert.deepEqual(check({ keepReason: 'owner-running' }, { afterMs: 100, at: new Map() }, 101), { reason: 'failed-copy-stays: not looked at yet', removed: false });
    return keptCopies[0]!.run(ctx);
  },
}];
