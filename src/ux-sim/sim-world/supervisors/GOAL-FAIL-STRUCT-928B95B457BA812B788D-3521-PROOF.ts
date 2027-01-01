// Device evidence waits must not be mistaken for a device fleet outage.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { butlerHome } from '../../../judge-butler/memory.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { reviewFleet } from '../../../kit/review-loop/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-928B95B457BA812B788D-3521-PROOF',
  title: 'Device evidence waits without a false fleet outage',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    mkdirSync(butlerHome(root), { recursive: true });
    const now = Date.parse('2027-01-04T01:00:00.000Z');
    const since = '2027-01-03T23:00:00.000Z';
    const topic = 'REAL-DEVICE-DONE-NEEDS-DEVICE-RECEIPT';
    const path = join(butlerHome(root), 'last-tick.json');
    const tick = (fleetGoals: unknown[]) => writeFileSync(path, JSON.stringify({
      at: '2027-01-04T00:59:00.000Z', level: 'live',
      queue: [{ cell: topic, since, lane: 'butler' }], deviceTopics: [topic], fleetGoals,
    }));
    const room = () => ({ review: [] as string[], judge: [] as string[] });
    tick([]);
    for (let i = 0; i < 3; i++) {
      const plan = reviewFleet(root, now + i * 60_000, [{ since }], 0, room, 0);
      if (!plan || !plan.needsAct) return simWorldFailure('missing review plan', 'missing-review-plan');
      await plan.act();
      const topics = JSON.parse(readFileSync(path, 'utf8')).deviceTopics;
      const device = failures(root).filter(row => row.line === 'REVIEW fleet unavailable for device-REAL' && row.closed === undefined);
      ctx.recorder.event('device-topic-wait', { iteration: i, topics, incidents: device.length });
      if (JSON.stringify(topics) !== '["REAL-DEVICE-DONE-NEEDS-DEVICE-RECEIPT"]') return simWorldFailure('device topic must remain visible', 'device-topic-disappeared');
      if (device.length !== 0) return simWorldFailure('REVIEW fleet unavailable for device-REAL', 'false-device-fleet-incident');
    }
    tick([{ kind: 'sim-scene', params: {
      cell: topic, world: 'supervisors', scene: 'GOAL-FAIL-STRUCT-928B95B457BA812B788D-3521-PROOF', pr: '1', head: 'a'.repeat(40),
    } }]);
    const plan = reviewFleet(root, now, [{ since }], 0, room, 0);
    if (!plan) return simWorldFailure('missing shortage plan', 'missing-shortage-plan');
    await plan.act();
    const rows = failures(root).filter(row => row.closed === undefined).map(row => row.line);
    ctx.recorder.event('judge-capacity-shortage', { incidents: rows });
    if (!rows.includes('REVIEW fleet unavailable for judge')) return simWorldFailure('judge capacity shortage was not reported', 'missing-judge-shortage');
    if (rows.includes('REVIEW fleet unavailable for device-REAL')) return simWorldFailure('REVIEW fleet unavailable for device-REAL', 'false-device-fleet-incident');
    return { ok: true };
  },
}];
