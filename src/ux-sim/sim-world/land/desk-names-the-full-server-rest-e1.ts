// Exercise the real desk dispatcher with synthetic host readings and a file-backed desk.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit, type RoomHost } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESK-NAMES-THE-FULL-SERVER-REST-E1', title: 'Unread server seats are not full or free',
  async run(ctx) {
    try {
      const now = 1700000000000, kinds = loadJobKinds();
      const exercise = (name: string, hosts: RoomHost[], registry: string[], held: number) => {
        const store = fileDeskStore(join(ctx.universeRoot, name), () => now);
        for (let i = 0; i < held; i++) {
          const job = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: `C${i}`, version: 'sim', build: 'sim' } }, now).job;
          store.write({ ...job, status: 'running', host: 'full', startedAt: new Date(now).toISOString() });
        }
        const queued = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, now).job;
        const result = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => hosts, registryHosts: () => new Set(registry), launch: () => 1, alive: () => true, kill: () => {} });
        return { why: result.waiting?.find(w => w.key === queued.key)?.why, launched: result.launched };
      };
      const full: RoomHost = { host: 'full', free: 4, slotCap: 4, tags: ['capability:userns'] };
      const missing = exercise('missing', [full], ['full', 'unread'], 4);
      assert.equal(missing.why, 'room-0, full busy (4 slots), unread seats unread');
      assert.deepEqual(missing.launched, []);
      const bad = exercise('bad', [{ host: 'unread', free: NaN, slotCap: 4, tags: ['capability:userns'] }], ['unread'], 0);
      assert.equal(bad.why, 'room-0, unread seats unread');
      assert.deepEqual(bad.launched, []);
      const free = exercise('free', [{ host: 'free', free: 4, slotCap: 4, tags: ['capability:userns'] }], ['free'], 0);
      assert.deepEqual(free.launched.map(row => row.host), ['free']);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'unread seats must not be full or free'); }
  },
}];
