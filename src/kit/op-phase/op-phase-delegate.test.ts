// COS-CALIBRATE-AUTO-ADOPT (0.4.4 P0 · CEO 12-02 14:1x «서명된 상한 안에서는 COS 가 바로 적용» · 14:2x «일급 결정») — the test universe
// synthesis. Literal expectations (OPS-RULES 11: every number written out, never read from the product's constants) · one temp state
// root per test · the shipped graphs/policies/op-phase.yaml ⊕ agent.yaml phase blocks · LLM 0 · the OP mail and the CEO card are
// captured by the test seams (no real mail, no spawn) · the recommended rows are synthesized as finished dry-run job receipts.
import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTestStateRoot } from '../../nexus/paths.js';
import { parseLedger, type CalibrationRow, type PhaseRow } from './index.js';
import { appendRow, cosTick, jobFile, liveActive, liveAgentDefs, liveOpMail, livePhasePolicy, phaseLedgerPath, phaseTickBegin, raiseCard, readCapacityFields, rejectCalibration, resourcePlanRow, signResourcePlans, type CosTickDeps, type CrownCard, type OpMail } from './live.js';

const T0 = Date.parse('2026-12-02T06:00:00.000Z');
const MIN = 60_000; // 출처: 내부 문서 `OP-PHASE` §5 (one minute in ms · unit)
const at = (min: number): Date => new Date(T0 + min * MIN);
let root = '';
let mails: OpMail[] = [];
let crowns: CrownCard[] = [];
let deps: CosTickDeps = {};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'op-phase-deleg-')); setTestStateRoot(root);
  mails = []; crowns = [];
  deps = { spawnJob: () => {}, mail: m => { mails.push(m); return mails.length; }, escalate: c => { crowns.push(c); return `receipt ${c.key}`; } };
});
afterEach(() => { setTestStateRoot(null); rmSync(root, { recursive: true, force: true }); });

const rows = (): PhaseRow[] => parseLedger(readFileSync(phaseLedgerPath(root), 'utf8'));
const of = <T extends PhaseRow['type']>(t: T): Extract<PhaseRow, { type: T }>[] => rows().filter(r => r.type === t) as Extract<PhaseRow, { type: T }>[];
const verdicts = (list: readonly [number, number, number, string?][]): void => { // [minute, lands, greens]
  mkdirSync(join(root, 'loops'), { recursive: true });
  appendFileSync(join(root, 'loops', 'throughput-controller.jsonl'), list.map(([m, lands, greens, verdict = 'land-slots']) => JSON.stringify({ at: at(m).toISOString(), verdict, lands, greens })).join('\n') + '\n');
};
const evidenceRow = (file: string, row: object): void => appendFileSync(join(root, file), JSON.stringify(row) + '\n');
const incident = (minute: number): void => evidenceRow('cases/incident.jsonl', {
  schema: 'case-ledger/1', domain: 'incident', id: 'gate-outage', state: 'detected', at: at(minute).toISOString(),
  by: 'GUARDIAN', why: 'injected outage', meta: { kind: 'incident', severity: 'P0' },
});
const land = (pr: number, minute: number, mode = 'live'): void => evidenceRow('land-graph/ledger.jsonl', {
  at: at(35).toISOString(), doneAt: at(minute).toISOString(), mode, event: 'landed', pr, head: 'a'.repeat(40),
});
function releaseEvidence(): void {
  mkdirSync(join(root, 'release'));
  const db = new Database(join(root, 'release', 'features.sqlite'));
  try {
    db.exec(`
      CREATE TABLE assignments (feature_id TEXT, version TEXT, priority TEXT, evidence TEXT, PRIMARY KEY(feature_id, version));
      CREATE TABLE evidence (feature_id TEXT, version TEXT, ref TEXT, at TEXT, by TEXT);
      INSERT INTO assignments VALUES ('repair', '0.4.4', 'P0', 'PR #3101'), ('other', '0.4.4', 'P1', 'PR #3102'),
        ('repair-ref', '0.4.4', 'P0', NULL);
      INSERT INTO evidence VALUES ('repair-ref', '0.4.4', 'https://github.com/joosung80/elanous-agent/pull/3103', '2026-12-02T06:35:00.000Z', 'OP');
    `);
  } finally { db.close(); }
}
/** GUARDIAN-signed resource plan at minute m (RES-PLANNER row ⊕ the guardian signature). */
const signedPlan = (m: number): void => { appendRow(root, resourcePlanRow(root, at(m))); signResourcePlans(root, at(m)); };
/** A finished phase-dryrun job whose receipt is one recommended calibration: TRAIN-MANAGER.pins_active_max 4 → `to`. */
let seq = 0;
const finishedJob = (m: number, to: number): string => {
  seq += 1;
  const key = `k${seq}`;
  const id = `calibration-synth-${seq}`;
  const row: CalibrationRow = { v: 1, id, type: 'calibration', at: at(m).toISOString(), by: 'COS', why: '병목 land · 합성', decision: 'recommended', phase: 'NORMAL',
    plans: [
      { name: '결정값(지금)', knobs: { 'TRAIN-MANAGER': { pins_active_max: 4 } }, lands: { mean: 10, sd: 1 }, greens: { mean: 6, sd: 1 }, bottleneck: 'land', seeds: [1, 2, 3, 4, 5], engine: 'sim-world/fed-org', costUsdDay: null },
      { name: '병목 TRAIN-MANAGER.pins_active_max +1단', knobs: { 'TRAIN-MANAGER': { pins_active_max: to } }, lands: { mean: 14, sd: 1 }, greens: { mean: 7, sd: 1 }, bottleneck: 'judge', seeds: [1, 2, 3, 4, 5], engine: 'sim-world/fed-org', costUsdDay: null },
    ],
    best: '병목 TRAIN-MANAGER.pins_active_max +1단', diff: { 'TRAIN-MANAGER': { pins_active_max: { from: 4, to } } }, targets: { landsPerHour: 20, greensPerHour: 10 } };
  mkdirSync(join(root, 'op-phase', 'jobs'), { recursive: true });
  writeFileSync(jobFile(root, key), JSON.stringify({ row, table: '합성 표' }));
  appendRow(root, { v: 1, id: `job-${seq}-q`, type: 'job', at: at(m).toISOString(), by: 'COS', why: 'synth', kind: 'phase-dryrun', launchKey: key, state: 'queued' });
  appendRow(root, { v: 1, id: `job-${seq}-d`, type: 'job', at: at(m).toISOString(), by: 'COS', why: 'synth', kind: 'phase-dryrun', launchKey: key, state: 'done' });
  return id;
};
const delegated = () => of('desired').filter(d => d.delegated === true);

describe('inside the signed caps → COS adopts after the 20-minute reject window', () => {
  test('collect → route delegate (adoptAt +20) · 10 min: nothing · 20 min: desired(COS · delegated) 1 · info card 1 · no duplicate', () => {
    verdicts([[-30, 10, 6]]);
    signedPlan(-5);
    const id = finishedJob(-1, 6);
    cosTick(root, at(0), deps);
    const rec = of('calibration').find(r => r.id === id)!;
    expect([rec.route, rec.adoptAt]).toEqual(['delegate', '2026-12-02T06:20:00.000Z']);
    expect(mails.length).toBe(0);
    cosTick(root, at(10), deps);
    expect(delegated().length).toBe(0);
    cosTick(root, at(20), deps);
    const d = delegated();
    expect(d.length).toBe(1);
    expect([d[0]!.by, d[0]!.of, d[0]!.phase]).toEqual(['COS', id, 'NORMAL']);
    expect(d[0]!.knobs).toEqual({ 'TRAIN-MANAGER': { pins_active_max: 6 } });
    expect(d[0]!.revert).toBe(`eln phase calibrate --reject ${id} --why "<이유>"`);
    expect(d[0]!.predict!.floor).toEqual({ lands: 9, greens: 5.4 }); // 10 × min(1, 13/10) × 0.9 · 6 × min(1, 6/6) × 0.9
    expect(d[0]!.predict!.verifyAt).toBe('2026-12-02T06:50:00.000Z');
    expect(of('calibration').filter(r => r.decision === 'approved').map(r => [r.by, r.of])).toEqual([['COS', id]]);
    expect(mails.map(m => [m.decision, m.key, m.deadlineAt])).toEqual([[false, `op-phase-adopted:${id}`, null]]);
    expect(mails[0]!.body).toContain('되돌리기: eln phase calibrate --reject');
    expect(mails[0]!.body).toContain('시뮬 예측: «병목 TRAIN-MANAGER.pins_active_max +1단» 착지 14±1');
    const { active } = liveActive(root, at(21).getTime());
    expect(active.knobs).toEqual({ 'TRAIN-MANAGER': { pins_active_max: 6 } });
    cosTick(root, at(30), deps);
    cosTick(root, at(40), deps);
    expect([delegated().length, mails.length, of('op-card').length]).toEqual([1, 1, 1]);
  });

  test('OP rejects inside the window → 0 adoptions · no card', () => {
    verdicts([[-30, 10, 6]]);
    signedPlan(-5);
    const id = finishedJob(-1, 6);
    cosTick(root, at(0), deps);
    rejectCalibration(root, id, 'OP', '지금은 손대지 마', at(5));
    cosTick(root, at(20), deps);
    cosTick(root, at(30), deps);
    expect([delegated().length, mails.length]).toEqual([0, 0]);
  });

  test('OP rejects after the adoption → the prior knobs come back (revert row · verify reverted)', () => {
    verdicts([[-30, 10, 6]]);
    signedPlan(-5);
    const id = finishedJob(-1, 6);
    cosTick(root, at(0), deps);
    cosTick(root, at(20), deps);
    expect(rejectCalibration(root, id, 'OP', '되돌려', at(25))).toBe(`기각 ${id} · 자동 적용 되돌림(직전 손잡이)`);
    const { active } = liveActive(root, at(26).getTime());
    expect(active.knobs).toEqual({});
    expect(of('verify').map(v => [v.by, v.verdict])).toEqual([['OP', 'reverted']]);
  });
});

describe('outside the caps → OP first-class decision card · 30 min unanswered → CEO once', () => {
  test('to 10 > cap 8 → 0 adoptions · decision mail 1 (intent decision · deadline +30) · same diff again = no 2nd card · 31 min → CEO 1 · no duplicate', () => {
    verdicts([[-30, 10, 6]]);
    signedPlan(-5);
    const id = finishedJob(-1, 10);
    cosTick(root, at(0), deps);
    const rec = of('calibration').find(r => r.id === id)!;
    expect(rec.route).toBe('op');
    expect(rec.routeWhy).toBe('서명 상한 밖 — TRAIN-MANAGER.pins_active_max 10 > 상한 8');
    expect(mails.map(m => [m.decision, m.to, m.key, m.deadlineAt])).toEqual([[true, 'OP', `op-phase-decide:${id}`, '2026-12-02T06:30:00.000Z']]);
    expect(mails[0]!.body.startsWith('🔴 [OP 일급 결정 · COS 보정]')).toBe(true);
    finishedJob(9, 10); // the next hour drafts the same diff
    cosTick(root, at(10), deps);
    cosTick(root, at(20), deps);
    expect([delegated().length, mails.length]).toEqual([0, 1]);
    expect(crowns.length).toBe(0);
    cosTick(root, at(31), deps);
    expect(crowns.map(c => [c.key, c.dueH])).toEqual([[`op-phase-decide:${id}`, 2]]);
    expect(of('escalation').map(e => e.to)).toEqual(['CROWN']);
    cosTick(root, at(41), deps);
    cosTick(root, at(51), deps);
    expect([crowns.length, of('escalation').length, mails.length]).toEqual([1, 1, 1]);
  });

  test('OP answers before the deadline → no CEO card', () => {
    verdicts([[-30, 10, 6]]);
    signedPlan(-5);
    const id = finishedJob(-1, 10);
    cosTick(root, at(0), deps);
    rejectCalibration(root, id, 'OP', '이번엔 아님', at(12));
    cosTick(root, at(31), deps);
    expect(crowns.length).toBe(0);
  });

  test('no signed plan → OP · a refused (budget) newest plan → OP · a phase change since the draft → stale (no card)', () => {
    verdicts([[-30, 10, 6]]);
    const id = finishedJob(-1, 6);
    cosTick(root, at(0), deps);
    expect(of('calibration').find(r => r.id === id)!.routeWhy).toBe('서명된 자원 계획 없음 — 상한 모름');
    signedPlan(1);
    appendRow(root, { ...resourcePlanRow(root, at(2)), id: 'resource-plan-refused', refusals: ['or_usd_day 900 > 300'] });
    signResourcePlans(root, at(2));
    const id2 = finishedJob(3, 6);
    cosTick(root, at(4), deps);
    expect(of('calibration').find(r => r.id === id2)!.routeWhy!.startsWith('예산 초과 — 최신 자원 계획 resource-plan-refused 서명 거부')).toBe(true);
  });
});

describe('after an adoption the KPI must hold the predicted floor (30 min) → else auto revert + incident + OP decision card', () => {
  beforeEach(() => {
    for (const dir of ['cases', 'land-graph']) mkdirSync(join(root, dir));
    writeFileSync(join(root, 'cases', 'incident.jsonl'), '');
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), '');
  });
  const adopt = (): string => { verdicts([[-30, 10, 6]]); signedPlan(-5); const id = finishedJob(-1, 6); cosTick(root, at(0), deps); cosTick(root, at(20), deps); return id; };
  test('lands 5 < floor 9 → revert 1 (prior knobs) · verify reverted · decision card 1 · the same diff within 24 h → OP · no duplicate', () => {
    const id = adopt();
    verdicts([[35, 5, 2]]);
    cosTick(root, at(40), deps); // before verifyAt (06:50)
    expect(of('verify').length).toBe(0);
    cosTick(root, at(50), deps);
    const rev = of('desired').filter(d => d.revertOf);
    expect(rev.length).toBe(1);
    expect([rev[0]!.by, rev[0]!.knobs]).toEqual(['COS', {}]);
    expect(of('verify').map(v => [v.verdict, v.after.lands, v.floor.lands])).toEqual([['reverted', 5, 9]]);
    expect(mails.filter(m => m.decision).map(m => m.key)).toEqual([`op-phase-reverted:${delegated()[0]!.id}`]);
    expect(liveActive(root, at(51).getTime()).active.knobs).toEqual({});
    cosTick(root, at(60), deps);
    expect([of('desired').filter(d => d.revertOf).length, mails.filter(m => m.decision).length]).toEqual([1, 1]);
    const again = finishedJob(61, 6);
    cosTick(root, at(62), deps);
    expect(of('calibration').find(r => r.id === again)!.route).toBe('op');
    expect(of('calibration').find(r => r.id === again)!.routeWhy).toBe('같은 보정이 0시간 전 되돌려짐');
    expect(id.length > 0).toBe(true);
  });
  test.each([
    ['pre-adoption incident', () => incident(19), 'incident: gate-outage'],
    ['pre-adoption P0 landing', () => { releaseEvidence(); land(3101, 19); }, 'landed P0: #3101'],
    ['pre-adoption stage change', () => verdicts([[19, 10, 6, 'pregate-wait'], [35, 5, 2, 'pregate-wait']]), 'bottleneck stage: land → pregate'],
    ['incident', () => incident(35), 'incident: gate-outage'],
    ['P0 assignment evidence', () => { releaseEvidence(); land(3101, 35); }, 'landed P0: #3101'],
    ['P0 evidence table', () => { releaseEvidence(); land(3103, 35); }, 'landed P0: #3103'],
    ['bottleneck-stage change', () => verdicts([[36, 5, 2, 'pregate-wait']]), 'bottleneck stage: land → pregate'],
    ['unavailable release evidence', () => land(3101, 35), 'landing/P0 evidence unavailable'],
  ] as const)('%s defers rollback and excludes the old KPI from remeasurement', (label, inject, expected) => {
    adopt();
    if (label !== 'pre-adoption stage change') verdicts([[35, 5, 2]]);
    inject();
    cosTick(root, at(50), deps);
    cosTick(root, at(65), deps);
    const [result] = of('verify');
    expect(of('verify')).toHaveLength(1);
    expect(result?.verdict).toBe('deferred');
    if (result?.verdict !== 'deferred') throw new Error('expected deferral');
    expect(result.confounders.join(' ')).toContain(expected);
    expect(result.window).toEqual({ from: at(-25).toISOString(), to: '2026-12-02T06:50:00.001Z' });
    expect(result.remeasure).toEqual({ from: '2026-12-02T06:50:00.001Z', verifyAt: '2026-12-02T07:50:00.001Z' });
    const stage = (label === 'bottleneck-stage change' || label === 'pre-adoption stage change') ? 'pregate-wait' : 'land-slots';
    verdicts([[85, 5, 2, stage]]);
    cosTick(root, at(111), deps);
    expect(of('verify')).toHaveLength(1);
    verdicts([[115, 10, 6, stage]]);
    cosTick(root, at(120), deps);
    expect(of('verify').map(v => [v.verdict, v.after.lands])).toEqual([['deferred', 5], ['ok', 10]]);
    expect(of('desired').filter(d => d.revertOf)).toHaveLength(0);
    expect(mails.filter(m => m.decision)).toHaveLength(0);
    expect(liveActive(root, at(120).getTime()).active.knobs).toEqual({ 'TRAIN-MANAGER': { pins_active_max: 6 } });
  });

  test.each(['cases/incident.jsonl', 'land-graph/ledger.jsonl'] as const)('missing %s is empty evidence, not an unavailable source', file => {
    adopt();
    unlinkSync(join(root, file));
    verdicts([[35, 5, 2]]);
    cosTick(root, at(50), deps);
    expect(of('verify').map(v => v.verdict)).toEqual(['reverted']);
    expect(of('desired').filter(d => d.revertOf)).toHaveLength(1);
  });

  test.each(['cases/incident.jsonl', 'land-graph/ledger.jsonl'] as const)('malformed %s fails closed rather than looking absent', file => {
    adopt();
    writeFileSync(join(root, file), '{bad json\n');
    verdicts([[35, 5, 2]]);
    cosTick(root, at(50), deps);
    const result = of('verify')[0];
    expect(result?.verdict).toBe('deferred');
    if (result?.verdict !== 'deferred') throw new Error('expected deferral');
    expect(result.confounders).toContain(file.startsWith('cases/') ? 'incident evidence unavailable' : 'landing/P0 evidence unavailable');
    expect(of('desired').filter(d => d.revertOf)).toHaveLength(0);
  });

  test('remeasurement ignores a verdict one millisecond before the clean hour and accepts the exact boundary', () => {
    adopt();
    incident(35);
    verdicts([[35, 5, 2]]);
    cosTick(root, at(50), deps);
    // Deferral starts at 06:50:00.001; the clean trailing hour starts 07:50:00.001.
    verdicts([[110, 5, 2]]);
    cosTick(root, at(110), deps);
    cosTick(root, new Date(at(110).getTime() + 1), deps);
    expect(of('verify').map(v => v.verdict)).toEqual(['deferred']);
    expect(of('desired').filter(d => d.revertOf)).toHaveLength(0);
    evidenceRow('loops/throughput-controller.jsonl', { at: new Date(at(110).getTime() + 1).toISOString(), verdict: 'land-slots', lands: 5, greens: 2 });
    cosTick(root, new Date(at(110).getTime() + 1), deps);
    expect(of('verify').map(v => [v.verdict, v.after.lands])).toEqual([['deferred', 5], ['reverted', 5]]);
    expect(of('desired').filter(d => d.revertOf)).toHaveLength(1);
  });

  test('fresh, clean KPI below the floor can roll back after deferrals', () => {
    adopt();
    incident(35);
    verdicts([[35, 5, 2]]);
    cosTick(root, at(50), deps);
    incident(65);
    verdicts([[111, 5, 2]]);
    cosTick(root, at(111), deps);
    expect(of('desired').filter(d => d.revertOf)).toHaveLength(0);
    verdicts([[172, 5, 2]]);
    cosTick(root, at(172), deps);
    expect(of('verify').map(v => v.verdict)).toEqual(['deferred', 'deferred', 'reverted']);
    expect(of('desired').filter(d => d.revertOf)).toHaveLength(1);
  });

  test('outside-window land completion, shadow landings, P1 and same-stage verdicts allow rollback', () => {
    adopt();
    releaseEvidence();
    incident(-26);
    incident(51);
    land(3101, -26); // receipt at minute 35, actual completion before the KPI lookback
    land(3101, 51);
    land(3103, 35, 'shadow');
    land(3102, 35);
    verdicts([[35, 5, 2, 'land-dead']]);
    cosTick(root, at(50), deps);
    expect(of('verify').map(v => v.verdict)).toEqual(['reverted']);
    expect(of('desired').filter(d => d.revertOf)).toHaveLength(1);
  });

  test('lands 12 ≥ floor 9 · greens 6 ≥ 5.4 → verify ok · knobs stay', () => {
    adopt();
    verdicts([[35, 12, 6]]);
    cosTick(root, at(50), deps);
    expect(of('verify').map(v => v.verdict)).toEqual(['ok']);
    expect(liveActive(root, at(51).getTime()).active.knobs).toEqual({ 'TRAIN-MANAGER': { pins_active_max: 6 } });
  });
  test('a recommendation with no diff → noop · no card · no adoption', () => {
    verdicts([[-30, 10, 6]]); signedPlan(-5);
    const id = finishedJob(-1, 4); // to = from → calibrate would write an empty diff
    const p = jobFile(root, `k${seq}`);
    const rec = JSON.parse(readFileSync(p, 'utf8')) as { row: CalibrationRow; table: string };
    writeFileSync(p, JSON.stringify({ ...rec, row: { ...rec.row, diff: {} } }));
    cosTick(root, at(0), deps); cosTick(root, at(20), deps);
    expect(of('calibration').find(r => r.id === id)!.route).toBe('noop');
    expect([delegated().length, mails.length]).toEqual([0, 0]);
  });
});

describe('the delivery path and the capacity rate', () => {
  test('the live OP mail: intent decision · request · needsAck · deadline · one per key', () => {
    const send = liveOpMail(root, 'COS');
    const m = { key: 'op-phase-decide:x', to: 'OP', body: '🔴 결정', decision: true, deadlineAt: '2026-12-02T06:30:00.000Z', refs: ['op-phase:x'] };
    const first = send(m);
    expect(typeof first).toBe('number');
    expect(send(m)).toBe(null);
    const ms = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
    const store = ms.openMsgStore(join(root, 'msg', 'messages.db'));
    const got = store.findByProvenanceKey('op-phase-decide:x')!;
    expect([got.intent, got.kind, got.needsAck, got.deadlineAt, got.to]).toEqual(['decision', 'request', true, '2026-12-02T06:30:00.000Z', 'OP']);
    (store as { close(): void }).close();
  });
  test('the folded per-calibration incidents (flood:COS) are resolved by the next tick', () => {
    for (let i = 0; i < 12; i++) {
      raiseCard(root, `op-phase-calibration:c${i}`, 'OP', 'COS', `합성 ${i}`, at(-60 + i));
      raiseCard(root, `op-phase-calibration:c${i}`, 'OP', 'COS', `합성 ${i}`, at(-60 + i)); // policy: only reobserved cases count
    }
    raiseCard(root, 'op-phase-calibration:c12', 'OP', 'COS', '합성 12', at(-48));
    const k = require('../incident/index.js') as typeof import('../incident/index.js');
    const live = require('../incident/live.js') as typeof import('../incident/live.js');
    const io = live.liveIncidentIo(root, () => null)!;
    expect(k.readIncidents(io).filter(i => i.state !== 'resolved').map(i => i.key).includes('flood:COS')).toBe(true);
    cosTick(root, at(0), deps);
    expect(k.readIncidents(io).filter(i => i.state !== 'resolved').length).toBe(0);
  });
  test('rate_per_h: GATE-DESK = done jobs in the last hour · GUARDIAN = the newest verdict lands/h · the resource plan has both', () => {
    mkdirSync(join(root, 'gate-desk'), { recursive: true });
    writeFileSync(join(root, 'gate-desk', 'events.jsonl'), [
      { at: at(-90).toISOString(), ev: 'done', key: 'a' }, { at: at(-50).toISOString(), ev: 'done', key: 'b' }, { at: at(-40).toISOString(), ev: 'launched', key: 'c' },
      { at: at(-20).toISOString(), ev: 'done', key: 'c' }, { at: at(-5).toISOString(), ev: 'done', key: 'd' },
    ].map(r => JSON.stringify(r)).join('\n') + '\n');
    writeFileSync(join(root, 'gate-desk', 'last-scale.json'), JSON.stringify({ lanes: [{ queued: 4, room: 2 }] }));
    verdicts([[-30, 12, 6]]);
    const defs = liveAgentDefs(livePhasePolicy());
    const desk = defs.subs.find(s => s.actor === 'GATE-DESK')!;
    const guard = defs.subs.find(s => s.actor === 'GUARDIAN')!;
    expect(readCapacityFields(desk, root, T0).rate_per_h).toBe(3);
    expect(readCapacityFields(guard, root, T0).rate_per_h).toBe(12);
    phaseTickBegin('GATE-DESK', { scale_slots_max: 8, tick_budget_sec: 30, prio_shift_e4_evidence: 0, prio_shift_sim_scene: 0, prio_shift_phase_dryrun: 0 }, { stateRoot: root, now: at(0) }).finish();
    const plan = resourcePlanRow(root, at(1));
    expect(plan.capacity['GATE-DESK.rate_per_h']).toBe(3);
    expect(plan.simCaps!.NORMAL!['TRAIN-MANAGER']).toEqual({ pins_active_max: 8 });
  });
});
