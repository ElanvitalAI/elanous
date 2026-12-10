// 12-09 09:50 audit on the live doctor: (1) it named «review» while the real first refusal was main's own baseline red (train
// classify «hold» — red that is not the car — 4× in the hour); main now comes before every stage. (2) the 09:28 due passed with
// failures 1 · ongoing and nobody took it — the first miss now hands the prescription to the stand-in in the same tick.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, draft, type Facts } from './index.js';
import { cycle, verify, type Episode, type Ports } from './cycle.js';
import { loadDoctor, mainRedNotCar } from './live.js';
import { runDoctorNode } from './node.js';
import { readFileSync } from 'node:fs';

const config = loadDoctor();
const now = Date.parse('2026-12-09T00:50:00Z');
const base: Facts = { at: now, throughputAt: null, overloadedHosts: [],
  risk: { at: new Date(now).toISOString(), schema: 'risk-phase@1', phase: 'test', sources: {} },
  metrics: { review_tick_health: 58, lands_per_hour: 12 } };

test('red that is not the car outranks the review stage', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-main-'));
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const at = (m: number) => new Date(now - m * 60_000).toISOString();
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), [
      ...[5, 15, 25, 35].map(m => ({ at: at(m), event: 'train.classify', pr: 1, choice: 'hold' })),
      { at: at(40), event: 'train.classify', pr: 2, choice: 'retry' },
      { at: at(90), event: 'train.classify', pr: 3, choice: 'hold' },   // outside the window
      { at: at(10), event: 'train.main-probe', verdict: 'green' },
    ].map(r => JSON.stringify(r)).join('\n') + '\n');
    const value = mainRedNotCar(root, now, config.policy);
    expect(value).toBe(4);
    const d = decide({ ...base, metrics: { ...base.metrics, main_red_not_car: value } }, config.policy, config.risk, config.targets, config.owners);
    expect(d.candidates[0]?.stage).toBe('main');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the first missed due hands the prescription on in the same tick; the card to COS still waits for failures_before_card', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-succ-'));
  try {
    const succeeded: string[] = [];
    const ports: Ports = { prescribe() {}, settle() {}, notice() {}, succeed: (row: Episode) => { succeeded.push(row.owner); } };
    const facts: Facts = { ...base, metrics: { review_tick_health: 58 } };
    const c = decide(facts, config.policy, config.risk, config.targets, config.owners).candidates[0]!;
    cycle(root, facts, c, draft(c, now, config.policy), config.policy, ports);
    const late = { ...facts, at: now + (config.policy.due_min + 1) * 60_000 };
    const failed = verify(root, late, config.policy, ports);
    expect(succeeded).toEqual(['REVIEW-LOOP']);
    expect(failed).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('every tick stamps last-tick.json at observe, even when the cycle ends before act (12-09 10:21 false-stop)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-stamp-'));
  try {
    const before = Math.floor(Date.now() / 1000) * 1000; // ISO keeps ms; the floor only guards a clock tick
    const out = await runDoctorNode({ input: { vars: { stateRoot: root } }, nodeInput: { operation: 'observe' }, outputs: {} } as never,
      { observe: async () => base, brain: async () => null } as never);
    expect((out as { outcome: string }).outcome).toBe('ok');
    const tick = JSON.parse(readFileSync(join(root, 'loop-agents', 'bottleneck-doctor', 'last-tick.json'), 'utf8')) as { at: string; stage: string };
    expect(Date.parse(tick.at) >= before).toBe(true);
    expect(tick.stage).toBe('observe');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
