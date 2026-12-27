import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rig } from '../fleet/spot-edge-conductor.js';
import { nodePlace } from '../../../kit/fleet-conductor/graph-nodes.js';
import { parseCapacityPolicy, planScale } from '../../../kit/gate-desk/capacity.js';
import { jobKindsPath, loadJobKinds } from '../../../kit/gate-desk/live.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PLACE-ZERO-NAMES-EVERY-HOST-PROOF',
  title: 'A placement tick names each closed host and counts pending missions',
  async run(ctx) {
    const now = new Date('2026-12-22T19:23:00Z');
    const dir = join(ctx.universeRoot, 'place-zero');
    const r = rig(dir, 'ZERO-PROOF', () => false, {
      resourceRoom: host => host === 'chosen' ? { cap: 1, left: 1, slots: 1 } :
        { cap: 0, left: 0, slots: 0, why: host.startsWith('disk') ? 'disk low' : 'overloaded' },
      launch: () => ({ ok: false, detail: 'chosen host refused the launch' }),
    });
    r.hosts = ['chosen', 'load1', 'load2', 'load3', 'disk1', 'disk2'];
    const result = nodePlace(r.d(now));
    assert.equal(result.outcome, 'refused');
    const reasons = JSON.parse(readFileSync(join(dir, 'empty-seat-reasons.json'), 'utf8')).hosts;
    assert.deepEqual(Object.keys(reasons).sort(), [...r.hosts].sort());
    const zeroTick = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).reverse().find(row => row.kind === 'place-tick');
    assert.equal(zeroTick.placed, 0);
    assert.deepEqual(zeroTick.hosts, reasons);
    assert.match(reasons.chosen, /refused the launch/);
    for (const h of ['load1', 'load2', 'load3']) assert.match(reasons[h], /overloaded/);
    for (const h of ['disk1', 'disk2']) assert.match(reasons[h], /disk/);

    const missionDir = join(ctx.universeRoot, 'pending'); mkdirSync(missionDir, { recursive: true });
    const m = rig(missionDir, 'PENDING-PROOF', () => false, {
      missionAvailable: () => ({ door: 'native', why: 'sim' }),
      launchMission: () => ({ ok: true, id: 'pending-mission', pending: true }),
    });
    m.hosts = ['mission-host', 'mission-host-2'];
    const ledgerPath = join(missionDir, 'ledger.json');
    const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
    ledger.goals['PENDING-PROOF-2'] = { ...ledger.goals['PENDING-PROOF'], id: 'PENDING-PROOF-2' };
    writeFileSync(ledgerPath, JSON.stringify(ledger));
    writeFileSync(join(missionDir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
    const base = m.d(now);
    const d = { ...base, policy: { ...base.policy, yield: { ...base.policy.yield, explorationShare: 0, forcedCapsule: false } } };
    nodePlace(d);
    const tick = readFileSync(join(missionDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).reverse().find(row => row.kind === 'place-tick');
    assert.equal(tick.placed, 0);
    assert.equal(tick.pending, 2);
    assert.equal(tick.reason, 'launching');
    assert.equal(tick.idle, false);

    const kinds = loadJobKinds(), kind = kinds.kinds.get('sim-scene')!;
    assert.ok(kind?.requiredHostTag);
    const job: Job = { schema: 1, key: 'scene', kind: kind.id, by: 'sim', params: {}, status: 'queued', attempt: 0,
      submittedAt: now.toISOString(), queuedAt: now.toISOString(), updatedAt: now.toISOString() };
    const plan = planScale({ jobs: [job], kinds, policy: parseCapacityPolicy(readFileSync(jobKindsPath(), 'utf8')),
      room: { [kind.lane]: 0 }, kindHostRoom: { [kind.id]: 0 }, roomZero: { [kind.lane]: { overloaded: 9 } },
      kindRoomZero: { [kind.id]: { 'disk low': 2 } }, rows: [], state: { lanes: {} }, nowMs: +now });
    const request = plan.requests.find(row => row.jobKind === kind.id);
    assert.ok(request, JSON.stringify(plan));
    assert.match(request.why, /disk low 2/);
    assert.deepEqual(request.reason.roomZero, { 'disk low': 2 });
    return { ok: true };
  },
}];
