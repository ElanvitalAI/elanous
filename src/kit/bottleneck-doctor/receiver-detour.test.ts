// 12-09 09:2x live findings on the bottleneck doctor: (1) four check metrics were null with no sign of it (situation.json 5 h stale) —
// an unobserved metric is now the doctor's own observation defect (one notice per metric per day); pregate_waiting reads the gate
// desk directly when the situation file is stale. (2) the prescription went to a receiver whose tick was 80 min old — it now
// goes to the stand-in with a detour line, and COS gets one detour notice (ELAN-DETOUR-BY-ROLE minimum).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { draft, decide, type Facts } from './index.js';
import { cycle, type Ports } from './cycle.js';
import { deskPregateWaiting, judgeStageKpi, liveReceiver, loadDoctor } from './live.js';

const config = loadDoctor();
const now = Date.parse('2026-12-09T00:20:00Z');

function tick(root: string, rel: string, ageMin: number) {
  const p = join(root, 'loop-agents', rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, '{}');
  utimesSync(p, (now - ageMin * 60_000) / 1000, (now - ageMin * 60_000) / 1000);
}

test('a receiver with a stale tick hands the prescription to the stand-in; a fresh one keeps it', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-detour-'));
  try {
    tick(root, 'review-loop/last-tick.json', 80);
    tick(root, 'train-manager/train-supervision.json', 5);
    expect(liveReceiver(root, 'REVIEW-LOOP', config.policy, now)).toEqual({ to: 'RUN-DOCTOR', detour: 'REVIEW-LOOP tick 80 min old > 30 min' });
    expect(liveReceiver(root, 'TRAIN-MANAGER', config.policy, now)).toEqual({ to: 'TRAIN-MANAGER', detour: null });
    expect(liveReceiver(root, 'DSP', config.policy, now)).toEqual({ to: 'RUN-DOCTOR', detour: 'DSP tick missing > 30 min' });
    expect(liveReceiver(root, 'NOT-LISTED', config.policy, now)).toEqual({ to: 'NOT-LISTED', detour: null });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('every unobserved check metric is one observation-defect notice per day to the source owner', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-unobserved-'));
  try {
    const notices: string[] = [];
    const ports: Ports = { prescribe() {}, settle() {}, notice: (key, to) => { notices.push(`${to}:${key}`); } };
    const facts: Facts = { at: now, throughputAt: null, overloadedHosts: [],
      risk: { at: new Date(now).toISOString(), schema: 'risk-phase@1', phase: 'test', sources: {} },
      metrics: { review_tick_health: 60, lands_per_hour: 15, greens_per_hour: 8, host_load_per_cpu: 0.5,
        idle_with_work: null, stalled_hands: null, ready_to_claim_per_hour: null, pregate_waiting: null } };
    const d = decide(facts, config.policy, config.risk, config.targets, config.owners);
    const c = d.candidates[0];
    cycle(root, facts, c, c ? draft(c, now, config.policy) : null, config.policy, ports);
    expect(notices.filter(n => n.includes(':doctor:unobserved:')).sort()).toEqual([
      'COS:doctor:unobserved:idle_with_work:2026-12-09', 'COS:doctor:unobserved:pregate_waiting:2026-12-09',
      'COS:doctor:unobserved:ready_to_claim_per_hour:2026-12-09', 'COS:doctor:unobserved:stalled_hands:2026-12-09',
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('pregate_waiting reads the gate desk queue directly (0 on an empty desk, never null)', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-desk-'));
  try { expect(deskPregateWaiting(root)).toBe(0); } finally { rmSync(root, { recursive: true, force: true }); }
});

// JUDGE-GREEN-ZERO-1209 (OP 20:2x): greens 0/h · judge queue 772 min read as «clear» — the throughput row was stale and carried no
// greens. The judge stage now reads the judge butler's own kpi and its queue wait is a judge-stage check.
test('judge stage: fresh judge tick kpi → greens and queue wait · stale tick → null · first red names judge', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-judge-'));
  try {
    const p = join(root, 'loop-agents', 'judge-butler', 'last-tick.json');
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, JSON.stringify({ at: '2026-12-09T00:10:00Z', kpi: { greensLastHour: 0, judgeQueueMedianWaitMin: 764 } }));
    expect(judgeStageKpi(root, now, 90)).toEqual({ greens: 0, queueWaitMin: 764 });
    expect(judgeStageKpi(root, now + 120 * 60_000, 90)).toEqual({ greens: null, queueWaitMin: null });
    const facts = { at: now, throughputAt: null, overloadedHosts: [], risk: { at: '', schema: 1, phase: 'doctor', sources: {} },
      metrics: { greens_per_hour: 0, judge_queue_median_wait: 764, pregate_waiting: 0, main_red_not_car: 0, review_tick_health: 0 } } as unknown as Facts;
    const d = decide(facts, config.policy, config.risk, config.targets, config.owners);
    expect(d.candidates.length).toBeGreaterThan(0);
    expect(new Set(d.candidates.map(c => c.stage))).toEqual(new Set(['judge']));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
