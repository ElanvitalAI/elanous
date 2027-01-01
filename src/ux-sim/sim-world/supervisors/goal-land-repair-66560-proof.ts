import assert from 'node:assert/strict';
import { sweepWorkspaceGc, workspaceGcPolicy, type WorkspaceGcPort, type WorkspaceRow } from '../../../worker/capsule-workspace-gc.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as endedFolders } from './ended-folders-saved-then-go.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66560-PROOF',
  title: 'Saved work and failed-copy retention coexist',
  async run(ctx) {
    const pr = await endedFolders[0]!.run(ctx);
    if (!pr.ok) return pr;
    try {
      const policy = workspaceGcPolicy();
      const now = Date.now();
      const copy = 'failed-copy';
      let row: WorkspaceRow | undefined = { path: copy, kind: 'autopsy', state: 'dead', ownerAlive: false,
        changedAt: now, expiresAt: now + policy.ttl, bytes: 0, upperBytes: 0, mounts: [] };
      const port: WorkspaceGcPort = {
        exclusive: fn => fn(), rows: () => row ? [{ ...row }] : [], folders: () => [],
        freeBytes: () => policy.yellow, put: value => { row = value; },
        salvage: () => {}, unmount: () => {}, remove: () => { row = undefined; },
        refusal: () => {}, prescription: () => {}, observe: () => {},
      };
      const at = new Map<string, string | null>([[copy, null]]);
      const failed = { at, afterMs: policy.ttl };
      sweepWorkspaceGc(port, { ...policy, failed }, now + policy.ttl);
      assert.equal(row?.keepReason, 'failed-copy-to-look-at', 'confirmed copy remains through expiry');
      at.delete(copy);
      sweepWorkspaceGc(port, { ...policy, failed }, now + policy.ttl + 1);
      assert.equal(row?.keepReason, 'failed-copy-stays: not looked at yet', 'unverified copy remains after expiry');
      at.set(copy, null);
      sweepWorkspaceGc(port, { ...policy, failed }, now + policy.ttl + 1);
      assert.equal(row, undefined, 'verified copy can go after expiry');
      ctx.recorder.event('goal-land-repair-66560.verified', { trackedFixtures: true, retention: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    }
  },
}];
