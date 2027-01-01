import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { butlerHome } from '../../judge-butler/memory.js';
import { failures } from '../failure-inbox/index.js';
import { reviewFleet } from './fleet.js';

const NOW = Date.parse('2027-01-04T01:00:00.000Z');
const TOPIC = 'REAL-DEVICE-DONE-NEEDS-DEVICE-RECEIPT';
const DEVICE_FAILURE = 'REVIEW fleet unavailable for device-REAL';

function writeTick(root: string, extra: Record<string, unknown> = {}) {
  const tickPath = join(butlerHome(root), 'last-tick.json');
  mkdirSync(butlerHome(root), { recursive: true });
  writeFileSync(tickPath, JSON.stringify({
    at: new Date(NOW - 60_000).toISOString(),
    level: 'live',
    queue: [{ cell: TOPIC, since: new Date(NOW - 120 * 60_000).toISOString(), lane: 'butler' }],
    deviceTopics: [TOPIC],
    ...extra,
  }));
}

const emptyRoom = () => ({ review: [] as string[], judge: [] as string[] });

test('device evidence topics stay visible without a device fleet outage, while judge shortage remains real', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-device-shortage-'));
  try {
    writeTick(root);
    for (let i = 0; i < 3; i++) {
      const plan = reviewFleet(root, NOW + i * 60_000, [{ since: new Date(NOW - 120 * 60_000).toISOString() }], 0, emptyRoom, 0);
      expect(plan?.needsAct).toBe(true);
      await plan!.act();
      expect(JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8')).deviceTopics).toEqual([TOPIC]);
    }
    expect(failures(root).filter(row => row.line === DEVICE_FAILURE && row.closed === undefined)).toEqual([]);

    writeTick(root, {
      fleetGoals: [{ kind: 'sim-scene', params: {
        cell: TOPIC, world: 'supervisors', scene: 'GOAL-CASE-REPAIR-928B95B4-3521-1-PROOF', pr: '1', head: 'a'.repeat(40),
      } }],
    });
    const shortagePlan = reviewFleet(root, NOW, [{ since: new Date(NOW - 120 * 60_000).toISOString() }], 0, emptyRoom, 0);
    await shortagePlan!.act();
    expect(failures(root).some(row => row.line === 'REVIEW fleet unavailable for judge' && row.closed === undefined)).toBe(true);
    expect(failures(root).some(row => row.line === DEVICE_FAILURE && row.closed === undefined)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
