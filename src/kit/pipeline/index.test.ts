// PIPELINE-RNR-ONE-STREAM — the contract parses and agrees with the repo (liaison map · decision routing · agents · stage-slots) · the
// «착지 가능» clauses cover every land-graph refusal class · the board tells saturation from failure · COS decides one step inside the
// signed cap (else OP) · the capsule health catches the 12-02 streak. Expected values are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseLiaisonMap } from '../liaison/index.js';
import { capsuleHealth, capsuleIncidentStep, decideStageCapacity, foldPipelineBoard, landableCoverage, parsePipelineContract, stageStateOf, type BoardSources, type PipelineContract } from './index.js';
import { deskLaneDemand, pipelineLintFindings } from './live.js';

const REPO = resolve(import.meta.dir, '../../..');
const contract = (): PipelineContract => {
  const r = parsePipelineContract(readFileSync(join(REPO, 'graphs/contracts/pipeline.yaml'), 'utf8'));
  if (!r.contract) throw new Error(r.errors.join('; '));
  return r.contract;
};
const T0 = Date.parse('2026-12-02T08:00:00.000Z');
const at = (min: number): string => new Date(T0 + min * 60_000).toISOString();
const cap = (actor: string, min: number, fields: Record<string, number>) => ({ type: 'capacity', at: at(min), actor, fields });

describe('graphs/contracts/pipeline.yaml', () => {
  test('parses: four stages in order, one A each, landable clauses', () => {
    const c = contract();
    expect([...c.order]).toEqual(['pregate', 'review', 'land', 'judge']);
    expect([...c.stages.values()].map(s => `${s.id}:${s.A}`)).toEqual(['pregate:GATE-DESK', 'review:REVIEW-LOOP', 'land:TRAIN-MANAGER', 'judge:REVIEW-LOOP']);
    expect(c.capacityOwner.A).toBe('COS');
    expect(c.supplyOwner.A).toBe('GUARDIAN');
    expect(c.landable.map(l => l.id)).toContain('security4-reviewed');
  });

  test('agrees with the repo: no lint error (rnr A · KPI measure · decision owner · knob · agent contract refs)', () => {
    const { map, errors } = parseLiaisonMap(readFileSync(join(REPO, 'graphs/policies/liaison-map.yaml'), 'utf8'));
    expect(errors).toEqual([]);
    const findings = pipelineLintFindings(map!, REPO);
    expect(findings.filter(f => f.level === 'error').map(f => `${f.code}: ${f.message}`)).toEqual([]);
  });

  test('a pipeline stage KPI with measure null is a lint error', () => {
    const text = readFileSync(join(REPO, 'graphs/policies/liaison-map.yaml'), 'utf8')
      .replace("measure: reviewWaitingOverSlots, want: { at_most: 0 }", 'measure: null, want: null');
    const { map } = parseLiaisonMap(text);
    const codes = pipelineLintFindings(map!, REPO).filter(f => f.level === 'error').map(f => f.code);
    expect(codes).toContain('pipeline-kpi-measure-null');
  });

  test('«착지 가능» covers every land-graph refusal class (one definition)', () => {
    const src = readFileSync(join(REPO, 'src/land-graph/land-graph.ts'), 'utf8');
    const union = /export type RefusalClass =([\s\S]*?);/u.exec(src)?.[1] ?? '';
    const classes = [...union.matchAll(/'([a-z0-9-]+)'/gu)].map(m => m[1]!);
    expect(classes.length).toBeGreaterThan(20); // 출처: 내부 문서 `PIPELINE-RNR` §4 — RefusalClass union (24 classes on 12-02)
    expect(landableCoverage(contract(), classes)).toEqual({ missing: [], unknown: [] });
  });
});

describe('board state — saturation vs failure (12-02)', () => {
  const b = () => contract().balance;
  test('12-02 review: queue 78 · running 0 · 8/8 failed → failing (not «ceiling reached»)', () => {
    const d = stageStateOf(b(), { at: at(0), actor: 'REVIEW-LOOP', fields: { queue: 78, running: 0, executed: 8, failed: 8 } }, 8, T0);
    expect(d.state).toBe('failing');
  });
  test('queue over 2 per slot with every slot running → saturated', () => {
    expect(stageStateOf(b(), { at: at(0), actor: 'REVIEW-LOOP', fields: { queue: 30, running: 8, executed: 8, failed: 0 } }, 8, T0).state).toBe('saturated');
  });
  test('queue over 2 per slot with idle slots and no failures → waiting (the A dispatches too little)', () => {
    expect(stageStateOf(b(), { at: at(0), actor: 'REVIEW-LOOP', fields: { queue: 30, running: 1, executed: 1, failed: 0 } }, 8, T0).state).toBe('waiting');
  });
  test('no demand row for 31 minutes → silent', () => {
    expect(stageStateOf(b(), { at: at(-31), actor: 'REVIEW-LOOP', fields: { queue: 1 } }, 8, T0).state).toBe('silent');
    expect(stageStateOf(b(), null, 8, T0).state).toBe('silent');
  });
});

describe('COS stage capacity decision', () => {
  const sources = (rows: BoardSources['rows'], knob = 8): BoardSources => ({
    // 출처: 내부 문서 `PIPELINE-RNR` §1 — 12-02 stage-slots.json review cap 8 (land 16 · test 4)
    now: T0, phase: 'NORMAL', rows, slots: { at: at(0), stages: { review: { cap: 8 }, test: { cap: 4 }, land: { cap: 16 } } },
    knob: (actor, name) => (actor === 'REVIEW-LOOP' && name === 'scale_max_parallel' ? { value: knob, desiredId: null, desiredAt: null } : null),
  });
  const saturated = [-35, -25, -15, -5].map(m => cap('REVIEW-LOOP', m, { queue: 30, running: 8, executed: 8, failed: 0 }));
  const ctx = (signed: number | null) => ({ baseOf: () => 8, signedCapOf: () => signed, lastDecidedAt: () => null });

  test('review saturated for 30+ minutes → one step up inside the signed cap (auto · no OP card)', () => {
    const c = contract(); const src = sources(saturated);
    const ds = decideStageCapacity(c, foldPipelineBoard(c, src), src, ctx(16)).filter(d => d.stage === 'review');
    expect(ds).toEqual([expect.objectContaining({ route: 'auto', action: 'raise', actor: 'REVIEW-LOOP', knob: 'scale_max_parallel', from: 8, to: 15 })]);
  });
  test('above the signed cap → auto to the cap and one OP first-class decision for the rest', () => {
    const c = contract(); const src = sources(saturated);
    const ds = decideStageCapacity(c, foldPipelineBoard(c, src), src, ctx(12)).filter(d => d.stage === 'review');
    expect(ds.map(d => `${d.route}:${'to' in d ? d.to : ''}`)).toEqual(['auto:12', 'op:15']);
  });
  test('no signed plan → OP decides (never an unsigned resource number)', () => {
    const c = contract(); const src = sources(saturated);
    const ds = decideStageCapacity(c, foldPipelineBoard(c, src), src, ctx(null)).filter(d => d.stage === 'review');
    expect(ds.map(d => d.route)).toEqual(['op']);
  });
  test('failing (the 12-02 shape) → the stage A owns it · the knob holds', () => {
    const c = contract(); const src = sources([-35, -25, -15, -5].map(m => cap('REVIEW-LOOP', m, { queue: 78, running: 0, executed: 8, failed: 8 })));
    const ds = decideStageCapacity(c, foldPipelineBoard(c, src), src, ctx(16)).filter(d => d.stage === 'review');
    expect(ds).toEqual([expect.objectContaining({ route: 'owner', state: 'failing', owner: 'REVIEW-LOOP' })]);
  });
  test('saturated for only 10 minutes → no decision yet', () => {
    const c = contract(); const src = sources([-10, -5].map(m => cap('REVIEW-LOOP', m, { queue: 30, running: 8, executed: 8, failed: 0 })));
    expect(decideStageCapacity(c, foldPipelineBoard(c, src), src, ctx(16)).filter(d => d.stage === 'review')).toEqual([]);
  });
  test('COS-STAGE-STARVATION-IS-BREACH: wait 0 across all stages with land 4/h < 50/h → breach + 1 OP cause card for most under-supplied stage', () => {
    const c = contract();
    const rows = [
      cap('GATE-DESK', -5, { queue: 0, running: 0, executed: 2, failed: 0, rate_per_h: 2 }),
      cap('REVIEW-LOOP', -5, { queue: 0, running: 0, executed: 2, failed: 0, rate_per_h: 12 }),
      cap('TRAIN-MANAGER', -5, { queue: 0, running: 0, executed: 2, failed: 0, rate_per_h: 4 }),
      cap('JUDGE-BUTLER', -5, { queue: 0, running: 0, executed: 2, failed: 0, rate_per_h: 8 }),
    ];
    const src: BoardSources = { ...sources(rows), targets: { landsPerHour: 50, greensPerHour: 10 } };
    const board = foldPipelineBoard(c, src);
    expect(board.balanceBreaches).toEqual(['pregate']);
    expect(decideStageCapacity(c, board, src, ctx(16))).toEqual([
      expect.objectContaining({ stage: 'pregate', route: 'op-cause', actor: 'GATE-DESK', ratePerH: 2, target: 50 }),
    ]);
    const metSrc: BoardSources = {
      ...sources([
        cap('GATE-DESK', -5, { queue: 0, running: 0, executed: 2, failed: 0, rate_per_h: 50 }),
        cap('REVIEW-LOOP', -5, { queue: 0, running: 0, executed: 2, failed: 0, rate_per_h: 50 }),
        cap('TRAIN-MANAGER', -5, { queue: 0, running: 0, executed: 2, failed: 0, rate_per_h: 50 }),
        cap('JUDGE-BUTLER', -5, { queue: 0, running: 0, executed: 2, failed: 0, rate_per_h: 10 }),
      ]),
      targets: { landsPerHour: 50, greensPerHour: 10 },
    };
    const metBoard = foldPipelineBoard(c, metSrc);
    expect(metBoard.balanceBreaches).toEqual([]);
    expect(decideStageCapacity(c, metBoard, metSrc, ctx(16))).toEqual([]);
  });
});

// COS-CAP-CARD-LANE-MIX (12-18 22:33Z): the GATE-DESK capacity row sums every desk lane (pregate 21 ⊕ pr-facts 44 ⊕ sim-scene 26 = 91)
// and the OP card read that as pregate demand. The pregate stage reads its own desk lane (last-scale.json · needSlots 2.5).
describe('COS stage capacity — the pregate stage reads its own desk lane', () => {
  const lastScale = (atMin: number) => ({ at: at(atMin), lanes: [
    { lane: 'pregate', queued: 21, running: 7, room: 1, needSlots: 2.5, over: true },
    { lane: 'pregate', jobKind: 'pregate-light', queued: 21, running: 7, room: 1, needSlots: 2.5, over: true },
    { lane: 'pr-facts', queued: 44, running: 1, room: 3, needSlots: 0, over: false },
    { lane: 'sim-scene', queued: 26, running: 0, room: 2, needSlots: 0, over: false },
  ] });
  // 출처: graphs/loop-agents/gate-desk/agent.yaml scale_slots_max NORMAL 8 · stage-slots test cap 8 (the knob in force = the cap)
  const sources = (laneAtMin: number | null): BoardSources => ({
    now: T0, phase: 'NORMAL', slots: { at: at(0), stages: { test: { cap: 8 }, review: { cap: 8 }, land: { cap: 16 } } },
    rows: [-35, -25, -15, -5].map(m => cap('GATE-DESK', m, { queue: 91, running: 8, executed: 10, failed: 0 })),
    knob: (actor, name) => (actor === 'GATE-DESK' && name === 'scale_slots_max' ? { value: 8, desiredId: null, desiredAt: null } : null),
    ...(laneAtMin === null ? {} : { lane: (actor: string, stage: string) => (actor === 'GATE-DESK' ? deskLaneDemand(lastScale(laneAtMin), stage) : null) }),
  });
  const ctx = { baseOf: () => 8, signedCapOf: () => null, lastDecidedAt: () => null };

  test('the desk lane parse skips the per-jobKind sub-row and other lanes', () => {
    expect(deskLaneDemand(lastScale(-1), 'pregate')).toEqual({ queued: 21, running: 7, needSlots: 2.5, at: at(-1) });
    expect(deskLaneDemand(lastScale(-1), 'review')).toBeNull();
    expect(deskLaneDemand(null, 'pregate')).toBeNull();
  });
  test('the board shows the lane queue 21, not the desk total 91', () => {
    const c = contract(); const b = foldPipelineBoard(c, sources(-1)).stages.find(s => s.id === 'pregate')!;
    expect(b.demand?.queue).toBe(21);
    expect(b.derived.state).toBe('saturated');
    expect(b.derived.why).not.toContain('91');
  });
  test('the OP card names the lane need (+2.5 · within ±3 of the lane) — never the desk-queue need', () => {
    const c = contract(); const src = sources(-1);
    const ds = decideStageCapacity(c, foldPipelineBoard(c, src), src, ctx).filter(d => d.stage === 'pregate');
    expect(ds.map(d => `${d.route}:${'from' in d ? d.from : ''}→${'to' in d ? d.to : ''}`)).toEqual(['op:8→11']);
    const d = ds[0] as { needSlots?: number; why: string };
    expect(Math.abs(d.needSlots! - 2.5)).toBeLessThanOrEqual(3);
    expect(d.why).toContain('필요 슬롯 +2.5');
    expect(d.why).not.toMatch(/\b(91|46)\b/u);
  });
  test('without a lane (or a stale one) the capacity row stands — the old desk-queue need (the mutation this cell removes)', () => {
    const c = contract();
    for (const src of [sources(null), sources(-40)]) {
      const ds = decideStageCapacity(c, foldPipelineBoard(c, src), src, ctx).filter(d => d.stage === 'pregate');
      expect(ds.map(d => 'to' in d ? d.to : null)).toEqual([46]);
    }
  });
  test('a lane inside its target (needSlots 0) → no raise even when the desk total is long', () => {
    const c = contract();
    const src: BoardSources = { ...sources(-1), lane: () => ({ queued: 21, running: 8, needSlots: 0, at: at(-1) }) };
    expect(decideStageCapacity(c, foldPipelineBoard(c, src), src, ctx).filter(d => d.stage === 'pregate')).toEqual([]);
  });
});

describe('capsule health', () => {
  test('a 200-long failure streak over a 50 window → ratio 0 · streak 50 · the last error kept', () => {
    const rs = Array.from({ length: 200 }, () => ({ doorOutcome: { ok: false, summary: "error: unknown option '--remote'" } }));
    expect(capsuleHealth(rs, 50)).toEqual({ successRatio: 0, window: 50, failStreak: 50, lastError: "error: unknown option '--remote'" });
  });
  test('one success at the end clears the streak', () => {
    const rs = [{ doorOutcome: { ok: false } }, { doorOutcome: { ok: false } }, { doorOutcome: { ok: true } }];
    expect(capsuleHealth(rs, 50)).toEqual({ successRatio: 0.33, window: 3, failStreak: 0, lastError: null });
  });
  // JUDGE-CAPSULE-RATIO-FRESH scene (12-14): the judge's last 50 receipts ran 12-13 05:12Z → 12-14 03:37Z (18 ok · 32 failed ·
  // the last 10 «HQ 임대 없음») and no capsule ran after; at 09:44Z the KPI still read 0.36 «위반» as if measured now.
  test('receipts older than the freshness window are left out — none left = «모름» (null), not yesterday\'s ratio', () => {
    const at = (iso: string, ok: boolean) => ({ finishedAt: iso, doorOutcome: { ok, summary: ok ? 'pass' : 'evidence run 은 본부(HQ 임대 보유) 호스트에서 실행한다' } });
    const old = [...Array.from({ length: 18 }, () => at('2026-12-13T19:48:00.000Z', true)), ...Array.from({ length: 32 }, () => at('2026-12-14T03:37:56.970Z', false))];
    const nowMs = Date.parse('2026-12-14T09:44:00.000Z');
    expect(capsuleHealth(old, 50).successRatio).toBe(0.36);   // without the window: the stale value
    expect(capsuleHealth(old, 50, { nowMs, maxAgeMin: 180 })).toEqual({ successRatio: null, window: 0, failStreak: 0, lastError: null, staleDropped: 50 });
    // a fresh capsule counts on its own — the stale tail does not drag it
    const fresh = [...old, at('2026-12-14T09:40:00.000Z', true)];
    expect(capsuleHealth(fresh, 50, { nowMs, maxAgeMin: 180 })).toMatchObject({ successRatio: 1, window: 1, failStreak: 0, staleDropped: 50 });
    // review r1: the window edge is inclusive (exactly 180 min old counts · 1 ms older does not)
    const edge = new Date(nowMs - 180 * 60_000).toISOString();
    const older = new Date(nowMs - 180 * 60_000 - 1).toISOString();
    expect(capsuleHealth([at(older, false), at(edge, true)], 50, { nowMs, maxAgeMin: 180 })).toMatchObject({ successRatio: 1, window: 1, staleDropped: 1 });
    // review r1 must-fix: a stale-only window neither raises nor resolves the capsule-failing incident; a fresh streak raises · a fresh success resolves
    expect(capsuleIncidentStep(capsuleHealth(old, 50, { nowMs, maxAgeMin: 180 }), 8)).toBeNull();
    expect(capsuleIncidentStep(capsuleHealth(old, 50), 8)).toBe('raise');
    expect(capsuleIncidentStep(capsuleHealth(fresh, 50, { nowMs, maxAgeMin: 180 }), 8)).toBe('resolve');
    // review r1 must-fix: a fresh success behind more infra refusals than the window is still found (the caller reads past the window)
    const infra = Array.from({ length: 60 }, () => ({ finishedAt: '2026-12-14T09:42:00.000Z', doorOutcome: { ok: false, outcomeClass: 'infra' } }));
    expect(capsuleHealth([at('2026-12-14T09:40:00.000Z', true), ...infra], 50, { nowMs, maxAgeMin: 180 })).toMatchObject({ successRatio: 1, window: 1 });
    // a receipt with no finishedAt is not «recent» under the window
    expect(capsuleHealth([{ doorOutcome: { ok: false } }], 50, { nowMs, maxAgeMin: 180 }).successRatio).toBeNull();
  });
});
