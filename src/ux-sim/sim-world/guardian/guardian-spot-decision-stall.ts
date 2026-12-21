import { AssertionError, deepStrictEqual, equal, fail } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decideCapacity, parseCapacityPolicy, type RequestRow } from '../../../kit/gate-desk/capacity.js';
import { wakeSpotWorkers } from '../../../kit/gate-desk/spot-wake.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const graph = 'guardian-spot-workers';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-SPOT-DECISION-STALL',
  title: 'OP order #428988 launches spot workers under standing approval for 26 missing pregate slots',
  async run({ universeRoot: root }) {
    // 17:44 KST, between cron windows. The desk caps its request but reports the full shortage.
    const now = new Date('2026-12-18T08:44:00Z');
    const request: RequestRow = {
      v: 1, id: '428988', type: 'request', kind: 'scale-up', by: 'GATE-DESK', why: 'OP #428988',
      at: '2026-12-18T08:43:00Z', expiresAt: '2026-12-18T08:53:00Z', ttlMin: 10, lane: 'test-run', slots: 4,
      reason: { queued: 130, oldestAgeMin: 15, estMin: 2, targetMin: 10, running: 0, room: 0, needSlots: 26 },
    };
    const desk = decideCapacity({
      rows: [request], nowMs: +now, planCapSlots: 27, candidates: [], leases: [], failures: [],
      policy: parseCapacityPolicy(readFileSync(join(repo, 'graphs/policies/job-kinds.yaml'), 'utf8')),
      spend: { estKrw: 0, capKrw: 4200000, usdKrw: 1400 },
    }, { requestLease: () => fail('No lease candidate'), releaseLease: () => {}, card: () => 'sim' });
    deepStrictEqual(desk.responses.map(r => [r.decision, r.grantedSlots, r.noCandidateNeed]), [['refused', 0, 26]]);

    const op: string[] = [];
    const world = spotWorld(root, { now, deskRows: () => [request, ...desk.rows], askOp: (_, detail) => op.push(detail) });
    const db = openTriggerRegistry(root);
    try {
      registerTrigger(db, readTriggerDecl(join(repo, 'graphs/triggers/guardian-spot-workers.yaml'), repo), { now, packageRoot: repo });
      const ports = { vars: { stateRoot: root, seatState: join(root, 'seat') }, scheduleAction: async () => {}, postCard: async () => 'sim' };
      await tickTriggers(db, { ...ports, now: () => new Date('2026-12-18T08:37:00Z'), runGraph: async (_, __, runId) => ({ status: 'done', runId }) });
      equal(wakeSpotWorkers(root, desk.responses, now)?.window, '2026-12-18T08:44:00.000Z', 'The refusal must wake the guardian immediately');
      equal(wakeSpotWorkers(root, desk.responses, now), null, 'Duplicate refusal must not queue another launch');
      const paths: string[][] = [];
      await tickTriggers(db, { ...ports, now: () => now, runGraph: async (decl, _, runId) => {
        equal(decl.graphId, graph);
        paths.push(await world.walk(graph));
        return { status: 'done', runId };
      } });
      deepStrictEqual(op, [], 'No second OP decision (#429007 or #429221)');
      deepStrictEqual(paths, [['facts', 'guard', 'launch', 'join', 'onboard', 'report', 'done']]);
      // Seven workers in the first wave, then two more to cover 26 slots at three per worker.
      equal(world.fleet().workers.filter(w => w.state === 'ready').length, 7);
      world.tick(3);
      await world.walk(graph);
      const launches = world.events().filter(e => e.kind === 'launch');
      equal(launches.length, 9);
      for (const e of launches) deepStrictEqual([e.decidedBy, e.requestIds, e.market, e.slots], ['standing', ['428988'], 'spot', 26]);
      equal(world.fleet().workers.filter(w => w.state === 'ready').length, 9);
      deepStrictEqual(op, []);
      return { ok: true };
    } catch (error) {
      if (error instanceof AssertionError) return { ok: false, diff: error.message };
      throw error;
    } finally {
      db.close();
      world.restoreEnv();
    }
  },
}];
