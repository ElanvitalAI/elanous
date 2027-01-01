import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lookAtSeats, type SeatGoal, type SeatRow } from './seat-wait.js';
import { failures } from '../failure-inbox/index.js';
import { liveDeps } from '../../loop-agent/bodies/hand-steward.js';
import { readFleetLine } from '../dispatch/fleet-line.js';

const now = new Date('2026-12-23T12:00:00.000Z');
const policy = { lateMs: 0, settleMs: 1000, restMs: 3600000, idsMax: 2, repairsMax: 2, windowMs: 3600000, gapMs: 60000 };
const why = 'the failure record does not say what went wrong';
const goals: SeatGoal[] = ['young', 'oldest', 'middle'].map((id, i) => ({ id, status: 'verified', wait: { code: 'no-detail', why, at: now.toISOString(), since: ['2026-12-23T11:50:00.000Z', '2026-12-23T11:00:00.000Z', '2026-12-23T11:30:00.000Z'][i]! } }));

test('no-detail repair and doctor record the bounded oldest held goals in action ids', () => {
  checkDetail();
});

test('no-detail repair and doctor record bounded oldest held goals in action and evidence ids', () => {
  checkDetail();
});

function checkDetail() {
  const root = mkdtempSync(join(tmpdir(), 'seat-detail-'));
  try {
    const deps = liveDeps(root);
    for (const repairs of [0, 2]) {
      const initial = lookAtSeats(goals, 1, null, policy, now);
      const last: SeatRow = { ...initial.row, repairs: { 'no-detail': repairs } };
      const step = lookAtSeats(goals, 1, last, policy, now).steps[0]!;
      expect(step.way).toBe(repairs ? 'doctor' : 'repair');
      expect(step.ids).toEqual(['oldest', 'middle']);
      expect(step.heldIds).toEqual(['oldest', 'middle']);
      deps.stepForSeats!(step, now);
      deps.stepForSeats!(step, now);
    }
    const zero = lookAtSeats(goals, 1, null, { ...policy, idsMax: 0 }, now).steps[0]!;
    expect(zero.heldIds).toEqual([]);
    expect(lookAtSeats([], 1, null, policy, now).steps).toEqual([]);
    expect(lookAtSeats(goals, null, null, policy, now).steps).toEqual([]);
    const rows = failures(root);
    expect(rows).toHaveLength(2);
    expect(rows.find(row => row.ref === 'fleet-wait:no-detail')?.evidence).toBe('3 goals held, the oldest for 60 minutes: the failure record does not say what went wrong. Held goal IDs: oldest, middle. Hold owner and door: graphs/policies/fleet-conductor.yaml hold_owners.no-detail');
    expect(rows.find(row => row.ref === 'fleet-wait:no-detail:after-two-repairs')?.evidence).toBe('Two repairs for fleet-wait:no-detail were opened and the hold stayed. Read what they changed and why it did not help, then name and fix the real cause. 3 goals held, the oldest for 60 minutes: the failure record does not say what went wrong. Held goal IDs: oldest, middle. Hold owner and door: graphs/policies/fleet-conductor.yaml hold_owners.no-detail');
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('host-side first step still writes its action ids to the fleet line', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-first-'));
  try {
    const hostGoals = goals.map(g => ({ ...g, wait: { ...g.wait!, code: 'host-room' } }));
    const step = lookAtSeats(hostGoals, 1, null, policy, now).steps[0]!;
    expect(step.way).toBe('first');
    expect(step.ids).toEqual(['oldest', 'middle']);
    liveDeps(root).stepForSeats!(step, now);
    const line = readFleetLine(join(root, 'loop-agents', 'dsp'), join(root, 'loop-agents', 'fleet-conductor'), now);
    expect(line.line?.front.map(x => x.id)).toEqual(['oldest', 'middle']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
