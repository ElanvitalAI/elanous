// LAND-SIGNAL-REFLEX (TWO-TIER-CLOCK slice 2c) — the reflex allocator senses land pressure from the train queue while the land tick
// waits to be dispatched · the sensed row keeps the cap fresh but never hides the land tick's own silence (synthetic queue · test universe).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planStageCap, stageSignals, stageSlotsTick } from './index.js';
import { liveStageSlotsPolicy, readStageSignals, recordAllocatorSignals, recordStageSignal, stageSignalsPath, unparkedQueueLines } from './live.js';

const QUEUE = [
  '44814|p1 head=d685563e9ec6 receipt=44814-d685563e9ec6-aws2 · OP',
  '44645|p1 head=b9091baf7161 receipt=44645-b9091baf7161-msb1',
  '44739|p1 green-intake head=0f011ef0ef0c · parked: repair-lane head=0f011ef0ef0cb3b36f55159e55c0d3e6f869b151 (conflict)',
  '44918|p0 head=f8b2746f59a1 receipt=44918-f8b2746f59a1-msb1',
  '44688|p1 green-intake head=624c8f90fd4f · parked: repair-lane head=624c8f90fd4fc75229f87b6d1b4ac19779b63ef6 (conflict)',
  '44745|p1 head=ab5bbf5231de receipt=44745-ab5bbf5231de-msb1',
  '44364|p1 green-intake head=f06bc344d6f5 · parked: repair-lane head=f06bc344d6f591c58bb661ffa28b8b606d4cc76a (conflict)',
];
const universe = () => {
  const root = mkdtempSync(join(tmpdir(), 'land-sense-'));
  const queue = join(root, 'land-graph', 'train', 'hq-lane.queue');
  mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
  writeFileSync(queue, `${QUEUE.join('\n')}\n`);
  return { root, queue };
};
const NOW = new Date('2026-12-09T19:20:00.000Z');
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();

test('C1: tick idle · last land row 20 min old · 7 lines (3 parked) → one sensed row waiting 4 · the cap is judged, not «no-signal»', () => {
  const { root, queue } = universe();
  const path = stageSignalsPath(root);
  recordStageSignal({ at: ago(20), stage: 'land', waiting: 6, cap: 4, done: 1, refused: {} }, { path });
  const out = recordAllocatorSignals({ now: NOW, stateRoot: root, busy: false, queuePath: queue });
  expect(out.some(l => l.startsWith('착지 신호 감각'))).toBe(true);
  const land = stageSignals(readStageSignals(path), 'land');
  expect([land.length, land.at(-1)!.waiting, land.at(-1)!.cap, land.at(-1)!.sensed]).toEqual([2, 4, 4, 'queue']);
  const p = liveStageSlotsPolicy().stages.land!;
  const plan = planStageCap({ now: NOW.getTime(), stage: 'land', policy: p, signals: land, current: 4, lastChangeAt: null, laneRoom: 50, ghShareLeft: null });
  expect(plan.blocked).not.toBe('no-signal');
});

test('C2: silence is measured on the tick rows — the sensed row does not reset it (TRAIN-MANAGER incident still fires)', () => {
  const { root, queue } = universe();
  const path = stageSignalsPath(root);
  recordStageSignal({ at: ago(20), stage: 'land', waiting: 6, cap: 4, done: 1, refused: {} }, { path });
  recordAllocatorSignals({ now: NOW, stateRoot: root, busy: false, queuePath: queue });
  const policy = liveStageSlotsPolicy();
  const r = stageSlotsTick({ now: NOW.getTime(), policy, signalRows: readStageSignals(path), prev: null, hosts: [], ghShareLeft: null });
  const silence = (r.snapshot.stages.land as { silence: { min: number | null; incident: boolean } }).silence;
  expect([silence.min, silence.incident]).toEqual([20, true]);
});

test('E1: the land tick holds the lock → the carried row as before · no sensed row', () => {
  const { root, queue } = universe();
  const path = stageSignalsPath(root);
  recordStageSignal({ at: ago(20), stage: 'land', waiting: 6, cap: 4, done: 1, refused: {} }, { path });
  recordAllocatorSignals({ now: NOW, stateRoot: root, busy: true, queuePath: queue });
  const last = stageSignals(readStageSignals(path), 'land').at(-1)!;
  expect([last.carried, last.sensed, last.waiting]).toEqual(['land tick holds the lock', undefined, 6]);
});

test('E2: last land row inside the signal period → no row', () => {
  const { root, queue } = universe();
  const path = stageSignalsPath(root);
  recordStageSignal({ at: ago(1), stage: 'land', waiting: 6, cap: 4, done: 1, refused: {} }, { path });
  recordAllocatorSignals({ now: NOW, stateRoot: root, busy: false, queuePath: queue });
  expect(stageSignals(readStageSignals(path), 'land').length).toBe(1);
});

test('E3: queue missing → no row (unknown, never 0) · counting skips parked and non-car lines', () => {
  const { root } = universe();
  const path = stageSignalsPath(root);
  recordStageSignal({ at: ago(20), stage: 'land', waiting: 6, cap: 4, done: 1, refused: {} }, { path });
  recordAllocatorSignals({ now: NOW, stateRoot: root, busy: false, queuePath: join(root, 'nope', 'hq-lane.queue') });
  expect(stageSignals(readStageSignals(path), 'land').length).toBe(1);
  expect(unparkedQueueLines(join(root, 'nope'))).toBeNull();
  const { queue } = universe();
  writeFileSync(queue, `${QUEUE.join('\n')}\n# note\n\n`);
  expect(unparkedQueueLines(queue)).toBe(4);
});
