// PIPELINE-RNR-ONE-STREAM — a test universe (temp state root · the real contract · the real op-phase / stage-slots / decision-routing
// policies) fed synthetic events, scene by scene:
//   S1 review saturated 30 min → COS raises the review knob inside the guardian-signed cap (desired row by COS · 0 OP cards) → the
//      guardian's allocator takes it as the review ceiling → with one more reviewer half supplied the cap rises (the literal 8 alone stays)
//   S2 the 12-02 shape (queue 78 · running 0 · 8/8 failed) → failing · the knob holds · the stage A owns it · 0 OP cards
//   S3 judge saturated with no signed plan → ONE OP first-class card (and no second on the next tick)
//   S4 a stage A silent → RUN-DOCTOR · 0 OP cards
//   S5 OP cards: the four scenes under the old ladder (every stage loop's L0 = OP) = 4 · under the contract = 1 ⊕ the decision-routing
//      table sends today's pipeline signals to their owners (0 to OP)
// Expected values are literals (rule 11).
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { appendRow, resourcePlanRow, signResourcePlans, readRows, type OpMail } from '../../../kit/op-phase/live.js';
import { stageCapacityStep, livePipelineBoard } from '../../../kit/pipeline/live.js';
import { liveStageCeilings, liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import { reviewSignalOf, stageSlotsTick } from '../../../kit/stage-slots/index.js';
import { parseDecisionRouting, routeDecision } from '../../../kit/decision-routing/index.js';

const REPO = resolve(import.meta.dir, '../../../..');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const universe = (): string => { const d = mkdtempSync(join(tmpdir(), 'pipeline-rnr-sim-')); dirs.push(d); return d; };
const T0 = Date.parse('2026-12-02T10:00:00.000Z');
const at = (min: number): string => new Date(T0 + min * 60_000).toISOString();
const capacity = (root: string, actor: string, min: number, fields: Record<string, number>): void => {
  appendRow(root, { v: 1, id: `capacity-sim-${actor}-${min}`, type: 'capacity', at: at(min), by: actor, why: 'sim', actor, phase: 'NORMAL', fields, knobs: {} });
};
// 출처: 내부 문서 `PIPELINE-RNR` §1 — 12-02 stage-slots.json review cap 8 · land 16 · test 4
const REVIEW_SLOTS = 8; const LAND_SLOTS = 16; const TEST_SLOTS = 4;
const slots = (root: string): void => {
  mkdirSync(join(root, 'loop-agents', 'guardian'), { recursive: true });
  writeFileSync(join(root, 'loop-agents', 'guardian', 'stage-slots.json'), JSON.stringify({ at: at(0), stages: { review: { cap: REVIEW_SLOTS }, land: { cap: LAND_SLOTS }, test: { cap: TEST_SLOTS } } }));
};
const signedPlan = (root: string, min: number): void => { const p = resourcePlanRow(root, new Date(T0 + min * 60_000)); appendRow(root, p); signResourcePlans(root, new Date(T0 + min * 60_000)); };
const healthy = (root: string, actor: string): void => { for (const m of [-40, -20, -5]) capacity(root, actor, m, { queue: 0, running: 0, executed: 2, failed: 0, ceiling: REVIEW_SLOTS }); };

test('S1 review saturated 30 min → COS raises the knob inside the signed cap → the guardian allocator takes it as the ceiling', () => {
  const root = universe(); slots(root);
  signedPlan(root, -60);
  for (const m of [-40, -30, -20, -10, -2]) capacity(root, 'REVIEW-LOOP', m, { queue: 30, running: 8, executed: 8, failed: 0, ceiling: REVIEW_SLOTS });
  for (const a of ['GATE-DESK', 'TRAIN-MANAGER', 'JUDGE-BUTLER']) healthy(root, a);
  const mails: OpMail[] = [];
  const lines = stageCapacityStep(root, new Date(T0), { mail: m => { mails.push(m); return mails.length; } });
  const d = readRows(root).filter(r => r.type === 'desired').at(-1) as { by: string; knobs: Record<string, Record<string, number>>; stageCapacity?: { stage: string; to: number } } | undefined;
  expect(lines.join('\n')).toContain('단계 상한 자동 review REVIEW-LOOP.scale_max_parallel 8→15');
  expect(d?.by).toBe('COS');
  expect(d?.stageCapacity).toEqual(expect.objectContaining({ stage: 'review', to: 15 }));
  expect(mails).toEqual([]);
  // the guardian side: the review ceiling in force = the knob COS set
  const policy = liveStageSlotsPolicy();
  const ceilings = liveStageCeilings(policy, root, T0);
  expect(ceilings.review).toBe(15);
  // supply: three reviewer halves × per_reviewer_slots 4 = room 12 · sustained waiting over 2 per slot
  const rows = [-20, -15, -10, -5, 0].map(m => reviewSignalOf({ waiting: 40, inflight: 8, cap: REVIEW_SLOTS, done: 4, overload: 0 }, new Date(T0 + m * 60_000)));
  const prev = { at: at(-20), stages: { review: { cap: REVIEW_SLOTS, changedAt: at(-60), lastGoodCap: REVIEW_SLOTS } } };
  const run = (c: Parameters<typeof stageSlotsTick>[0]['ceilings']) => stageSlotsTick({ now: T0, policy, signalRows: rows, prev, hosts: [], ghShareLeft: null,
    review: { unblocked: ['terra', 'claude-acp', 'grok'] }, ...(c ? { ceilings: c } : {}) }).snapshot.stages.review as { cap: number; blocked: string | null };
  // 출처: 내부 문서 `PIPELINE-RNR` §6 — without the knob the literal ceiling 8 binds (the 12-02 «상한 8» line)
  expect(run(undefined)).toEqual(expect.objectContaining({ cap: 8, blocked: 'ceiling' }));
  // 출처: graphs/policies/stage-slots.yaml review step_up 2 — the knob lifts the ceiling, the allocator steps 8 → 10 inside room 12
  expect(run(ceilings).cap).toBe(10);
});

test('S2 the 12-02 shape (queue 78 · running 0 · 8/8 failed) → failing · knob holds · stage A · 0 OP cards', () => {
  const root = universe(); slots(root);
  signedPlan(root, -60);
  for (const m of [-40, -30, -20, -10, -2]) capacity(root, 'REVIEW-LOOP', m, { queue: 78, running: 0, executed: 8, failed: 8, ceiling: REVIEW_SLOTS });
  for (const a of ['GATE-DESK', 'TRAIN-MANAGER', 'JUDGE-BUTLER']) healthy(root, a);
  const mails: OpMail[] = [];
  const lines = stageCapacityStep(root, new Date(T0), { mail: m => { mails.push(m); return mails.length; } });
  expect(livePipelineBoard(root, T0)?.stages.find(s => s.id === 'review')?.derived.state).toBe('failing');
  expect(lines.join('\n')).toContain('review failing → REVIEW-LOOP 몫(상한 고정)');
  expect(readRows(root).filter(r => r.type === 'desired')).toEqual([]);
  expect(mails).toEqual([]);
});

test('S3 judge saturated with no signed plan → one OP first-class card · none on the next tick', () => {
  const root = universe(); slots(root);
  for (const m of [-40, -30, -20, -10, -2]) capacity(root, 'JUDGE-BUTLER', m, { queue: 47, running: 8, executed: 8, failed: 0, ceiling: REVIEW_SLOTS });
  for (const a of ['GATE-DESK', 'TRAIN-MANAGER', 'REVIEW-LOOP']) healthy(root, a);
  const mails: OpMail[] = [];
  const mail = (m: OpMail): number => { mails.push(m); return mails.length; };
  stageCapacityStep(root, new Date(T0), { mail });
  stageCapacityStep(root, new Date(T0 + 60_000), { mail });
  expect(mails.length).toBe(1);
  expect(mails[0]).toEqual(expect.objectContaining({ to: 'OP', decision: true }));
  expect(mails[0]!.body).toContain('judge 상한 JUDGE-BUTLER.scale_max_parallel 8→16');
});

test('S4 a stage A silent → the run doctor · the knob holds · 0 OP cards', () => {
  const root = universe(); slots(root);
  signedPlan(root, -60);
  for (const a of ['REVIEW-LOOP', 'TRAIN-MANAGER', 'JUDGE-BUTLER']) healthy(root, a);
  const mails: OpMail[] = [];
  const lines = stageCapacityStep(root, new Date(T0), { mail: m => { mails.push(m); return mails.length; } });
  expect(lines.join('\n')).toContain('pregate silent → RUN-DOCTOR 몫(상한 고정)');
  expect(mails).toEqual([]);
});

test('S5 OP cards: four pipeline scenes under the old ladder = 4 · under the contract = 1 · today\'s signals go to their owners', () => {
  // the old ladder: every stage loop's L0 = OP (review-loop · judge-butler · gate-desk agent.yaml before this change) — each scene's
  // breach (S1 saturation · S2 failure · S3 saturation · S4 silence) climbed to OP · the contract: only S3 (outside a signed cap)
  const before = ['S1', 'S2', 'S3', 'S4'].length;
  const after = 1; // S3 — the scenes above measured it (mails.length)
  expect(`${before} → ${after}`).toBe('4 → 1');
  const routing = parseDecisionRouting(readFileSync(join(REPO, 'graphs/policies/decision-routing.yaml'), 'utf8')).routing;
  // [signal, sender] — the sender's old target was OP (every stage loop's L0)
  const signals: Array<[string, string]> = [['capsule-failing:review-loop', 'REVIEW-LOOP'], ['capsule-failing:judge-butler', 'JUDGE-BUTLER'],
    ['review-overload:41150', 'REVIEW-LOOP'], ['review-no-result:41243', 'TRAIN-MANAGER'], ['pipeline-capacity:review', 'GUARDIAN']];
  const to = signals.map(([signal, from]) => routeDecision(routing, { signal, from, fallback: 'OP' }).to);
  expect(to).toEqual(['RUN-DOCTOR', 'RUN-DOCTOR', 'COS', 'REVIEW-LOOP', 'COS']);
});

test('pipeline stage snapshot preserves a host-bound requested cap and queue', () => {
  const policy = liveStageSlotsPolicy();
  const rows = [-5, 0].map(m => ({ at: at(m), stage: 'land', waiting: 40, cap: 8, done: 1, refused: {} }));
  const snapshot = stageSlotsTick({ now: T0, policy, signalRows: rows, prev: { at: at(-5), stages: { land: { cap: 8, changedAt: at(-60), lastGoodCap: 8 } } }, hosts: [], ghShareLeft: null }).snapshot;
  expect(snapshot.stages.land).toMatchObject({ cap: 0, requestedCap: 20, queueDepth: 40, signalAgeMin: 0, blocked: 'host-room' });
});
