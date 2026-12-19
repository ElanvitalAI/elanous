import { strict as assert } from 'node:assert';
import { Database } from 'bun:sqlite';
import { readIdleCells } from '../../../fed-state/idle-kpi-live.js';
import { classifyIdleLive } from '../../../fed-state/idle-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IDLE-PROBE-8S-TIMEOUT-PROOF',
  title: 'Idle ownership projection honours a writer reset',
  async run(ctx) {
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE assignments (version TEXT, feature_id TEXT, owner TEXT, status TEXT);
        CREATE TABLE events (seq INTEGER PRIMARY KEY, version TEXT, feature_id TEXT, field TEXT, "to" TEXT);
        INSERT INTO assignments VALUES ('v', 'a', NULL, 'yellow');
        INSERT INTO events VALUES (1, 'v', 'a', 'writer', '{"seat":"HAND"}'), (2, 'v', 'a', 'claim', NULL);`);
      const result = classifyIdleLive({ panes: [{ seat: 'HAND', state: 'IDLE', sinceMs: 1 }],
        cells: readIdleCells(db), leases: [], nowMs: 2, isHand: () => true, hasWork: () => true });
      assert.deepEqual(result, { idleWithWork: [{ seat: 'HAND', sinceMs: 1 }], stalledHolders: [] });
      ctx.recorder.event('idle-ownership-projection', result);
      return { ok: true };
    } finally { db.close(); }
  },
}];
