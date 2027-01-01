// GOAL-CASE-REPAIR-928B95B4-3521-1-PROOF — Device topics wait without fleet outage.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { butlerHome } from '../../../judge-butler/memory.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { reviewFleet } from '../../../kit/review-loop/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TOPIC = 'REAL-DEVICE-DONE-NEEDS-DEVICE-RECEIPT';
const DEVICE_FAILURE = 'REVIEW fleet unavailable for device-REAL';
const JUDGE_FAILURE = 'REVIEW fleet unavailable for judge';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-928B95B4-3521-1-PROOF',
    title: 'Device topics wait without fleet outage',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'state');
      mkdirSync(butlerHome(root), { recursive: true });
      const now = Date.parse('2027-01-04T01:00:00.000Z');
      const since = new Date(now - 120 * 60_000).toISOString();
      const tickPath = join(butlerHome(root), 'last-tick.json');
      const writeTick = (fleetGoals: unknown[] = []) => writeFileSync(tickPath, JSON.stringify({
        at: new Date(now - 60_000).toISOString(), level: 'live',
        queue: [{ cell: TOPIC, since, lane: 'butler' }], deviceTopics: [TOPIC], fleetGoals,
      }));
      const room = () => ({ review: [] as string[], judge: [] as string[] });
      writeTick();
      for (let i = 0; i < 3; i++) await reviewFleet(root, now + i * 60_000, [{ since }], 0, room, 0)!.act();
      const tick = JSON.parse(readFileSync(tickPath, 'utf8')) as { deviceTopics?: string[] };
      const deviceIncident = failures(root).some(row => row.line === DEVICE_FAILURE && row.closed === undefined);
      ctx.recorder.event('device-topic-wait', { topic: TOPIC, retained: tick.deviceTopics?.includes(TOPIC) === true, deviceIncident });
      if (tick.deviceTopics?.includes(TOPIC) !== true) return simWorldFailure(`Expected device topic ${TOPIC} to remain; observed ${JSON.stringify(tick.deviceTopics)}`, 'device-topic-disappeared');
      if (deviceIncident) return simWorldFailure(`Expected no device fleet incident; observed ${DEVICE_FAILURE}`, DEVICE_FAILURE);

      writeTick([{ kind: 'sim-scene', params: {
        cell: TOPIC, world: 'supervisors', scene: 'GOAL-CASE-REPAIR-928B95B4-3521-1-PROOF', pr: '1', head: 'a'.repeat(40),
      } }]);
      await reviewFleet(root, now, [{ since }], 0, room, 0)!.act();
      const judgeIncident = failures(root).some(row => row.line === JUDGE_FAILURE && row.closed === undefined);
      ctx.recorder.event('judge-capacity-shortage', { outstanding: 1, judgeIncident });
      if (!judgeIncident) return simWorldFailure(`Expected judge capacity incident ${JUDGE_FAILURE}; observed none`, 'judge-capacity-shortage-not-reported');
      if (failures(root).some(row => row.line === DEVICE_FAILURE && row.closed === undefined)) return simWorldFailure(`Expected no device fleet incident; observed ${DEVICE_FAILURE}`, DEVICE_FAILURE);
      return { ok: true };
    },
  },
];
