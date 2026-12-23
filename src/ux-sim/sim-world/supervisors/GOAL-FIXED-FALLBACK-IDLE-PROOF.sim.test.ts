// FLEET-CANDIDATES-TRUTH (12-22): one fixed machine is the paid fallback. The pick ignored load, so an overloaded aws9 (14.7 of 8 cores)
// was chosen and refused while an idle 16-core peer was turned away as «outside fixed fallback». Real place node ⊕ real admission.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeExecution, nodePlace } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionPad } from '../../../kit/fleet-conductor/mission-pad.js';
import { fleetResourceRoom, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { loadReadinessContract, readinessContractPath } from '../../../kit/host-readiness/contract.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';

const now = new Date('2026-12-22T02:35:36.000Z');

function place(load: Record<string, number>) {
  const root = mkdtempSync(join(tmpdir(), 'fallback-idle-'));
  try {
    const facts = Object.entries(load).map(([host, load1], priority) => ({ ...missionFact(host, +now, false), priority, load1 }));
    const inputs = { facts, evidence: facts, slots: null };
    const launches: string[] = [];
    const c = rig(join(root, 'loop-agents', 'fleet-conductor'), 'GOAL-A', () => false, {
      market: () => 'fixed',
      resourceRoom: (h, n, body, bodies) => fleetResourceRoom(h, n, body, +now, root, inputs, { event() {} }, bodies),
      hosts: (_purpose, request) => request ? gatePlacement(+now, { event() {} }, root, inputs)({ ...request, purpose: 'ta-launch',
        kind: 'fleet-batch', action: request.body === 'codex-mission' ? 'mission' : 'fleet-goal' }) : Object.keys(load),
      missionAvailable: h => missionPad(facts.find(f => f.host === h), false, null, +now),
      launchMission: h => { launches.push(h); return { ok: true, id: crypto.randomUUID() }; },
      readMission: () => ({ status: 'running', id: 'receipt' }),
    });
    const d = c.d(now);
    nodeExecution(d);
    nodePlace(d);
    return launches;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('an overloaded first fixed machine hands the fallback to the idle one', () => {
  expect(place({ first: 60, second: 1 })).toEqual(['second']);
});

test('the order stays when the first is not overloaded, and only one fixed machine is used', () => {
  expect(place({ first: 1, second: 1 })).toEqual(['first']);
});

test('every fixed machine overloaded means no launch', () => {
  expect(place({ first: 60, second: 60 })).toEqual([]);
});

/** One admission with the policy file the live door reads. */
function admit(load: Record<string, number>, pads: number | null, purpose: 'ta-launch' | 'pregate' = 'ta-launch', gates: number | null = 1) {
  const root = mkdtempSync(join(tmpdir(), 'fixed-pads-'));
  const before = process.env.ELANOUS_RESOURCE_READINESS_POLICY;
  try {
    const file = join(root, 'resource-readiness.yaml');
    const text = readFileSync(readinessContractPath(), 'utf8');
    writeFileSync(file, text.replace(/^  fixed_pads_max: .*\n/m, pads === null ? '' : `  fixed_pads_max: ${pads}\n`)
      .replace(/^  fixed_gates_max: .*\n/m, gates === null ? '' : `  fixed_gates_max: ${gates}\n`));
    process.env.ELANOUS_RESOURCE_READINESS_POLICY = file;
    const facts = Object.entries(load).map(([host, load1], priority) => ({ ...missionFact(host, +now, false), priority, load1 }))
      .map(f => {   // ready for the gate lanes too, so only the one-fallback rule can turn a machine away
        const readiness = { ...f.readiness!, passed: [...loadReadinessContract().checks.keys()] };
        return { ...f, roles: ['hand', 'gate'] as (typeof f.roles)[number][], readiness, capability: healMeasurements(readiness, null) };
      });
    const inputs = { facts, evidence: facts, slots: null };
    let skipped: Record<string, string> = {};
    const hosts = gatePlacement(+now, { event: row => { if (row.skipped) skipped = row.skipped as Record<string, string>; } }, root, inputs)({ kind: 'fleet-batch', key: 'k', purpose,
      candidates: facts.map(f => ({ host: f.host })), ...(purpose === 'ta-launch' ? { action: 'mission', body: 'codex-mission', rooms: {} } : {}) });
    return { hosts: [...hosts].sort(), skipped };
  } finally {
    if (before === undefined) delete process.env.ELANOUS_RESOURCE_READINESS_POLICY; else process.env.ELANOUS_RESOURCE_READINESS_POLICY = before;
    rmSync(root, { recursive: true, force: true });
  }
}
const three = { first: 1, second: 1, third: 1 };

test('fixed_pads_max admits that many idle fixed machines at once', () => {
  const one = admit(three, 1), two = admit(three, 2), all = admit(three, 9);
  expect(one.hosts).toEqual(['first']);
  expect(one.skipped).toMatchObject({ second: 'outside fixed fallback', third: 'outside fixed fallback' });
  expect(two.hosts).toEqual(['first', 'second']);
  expect(all.hosts).toEqual(['first', 'second', 'third']);
});

test('the places go to the idle machines first', () => {
  expect(admit({ first: 60, second: 1, third: 1 }, 2).hosts).toEqual(['second', 'third']);
});

test('a policy without the value keeps one machine', () => {
  expect(admit(three, null).hosts).toEqual(['first']);
});

test('gates and pads are counted apart, and a policy without the value keeps one gate', () => {
  const one = { hosts: ['first'], skipped: { second: 'outside fixed fallback', third: 'outside fixed fallback' } };
  expect(admit(three, 9, 'pregate')).toEqual(one);
  expect(admit(three, 9, 'pregate', null)).toEqual(one);
  expect(admit(three, 1, 'ta-launch', 9).hosts).toEqual(['first']);
});

test('fixed_gates_max lets that many paid gates take checks, the idle ones first (12-23: two of three stood outside)', () => {
  expect(admit(three, 1, 'pregate', 3)).toEqual({ hosts: ['first', 'second', 'third'], skipped: {} });
  expect(admit({ first: 60, second: 1, third: 1 }, 1, 'pregate', 2).hosts).toEqual(['second', 'third']);
  expect(admit({ first: 60, second: 60, third: 1 }, 1, 'pregate', 3).hosts).toEqual(['third']); // a full one is still refused
});
