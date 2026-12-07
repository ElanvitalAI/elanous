// kit/top-blocker — pure rank · route · line · KPI (OP-TURN-STATE-FIRST). Expected values are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadLiaisonMap } from '../liaison/index.js';
import { fedCandidates, parseTopBlockerPolicy, rankTopBlocker, topBlockerKpi, topBlockerLine, type TopLedgerRow, judgeButlerResult } from './index.js';

const POLICY = `top_blocker:
  recheck_min: 10
  auto_grace_min: 120
  throughput_fresh_min: 130
  snapshot_stale_min: 20
  kpi_window_h: 24
  ledger_keep: 50
  kinds:
    open-blocks: { weight: 75, owner: OP, handler: block-clock }
    green-judge: { weight: 70, owner: JUD, handler: "throughput:green-judge" }
    ready-drought: { weight: 58, owner: DSP }
    idle-with-work: { weight: 40, owner: DSP, handler: idle-wake, assign_within_min: 10, ladder: [DSP, RUN-DOCTOR, COS] }
    needs-assignment: { weight: 30, stage: 배정 }
    mail-backlog: { weight: 10, owner: OP }
`;
const NOW = new Date('2026-11-29T11:00:00.000Z');
const p = parseTopBlockerPolicy(POLICY);

describe('kit/top-blocker', () => {
  test('shipped op-world.yaml: land/pregate kinds go to the loop agent that does the work · no kind owned by a seat-less address', () => {
    const shipped = parseTopBlockerPolicy(readFileSync(join(import.meta.dir, '..', '..', '..', 'graphs', 'policies', 'op-world.yaml'), 'utf8'));
    const owner = (k: string) => shipped.kinds[k]?.owner;
    expect([owner('land-dead'), owner('land-stale'), owner('pregate-blind'), owner('pregate-wait')]).toEqual(['TRAIN-MANAGER', 'TRAIN-MANAGER', 'GUARDIAN', 'GUARDIAN']);
    expect(Object.entries(shipped.kinds).filter(([, v]) => v.owner && ['RES', 'REL', 'RES-INFRA'].includes(v.owner)).map(([k]) => k)).toEqual([]);
  });
  test('policy: numbers from YAML · unreadable = nothing AUTO', () => {
    expect(p.readable).toBe(true);
    expect(p.autoGraceMin).toBe(120);
    expect(p.kinds['green-judge']).toEqual({ weight: 70, owner: 'JUD', handler: 'throughput:green-judge' });
    const bad = parseTopBlockerPolicy('nope: 1');
    expect(bad.readable).toBe(false);
    const t = rankTopBlocker([{ kind: 'open-blocks', count: 3, signal: 's', ids: [], result: 'done' }], bad, [], NOW);
    expect(t).toMatchObject({ route: 'owner', owner: 'ORG-SENSOR', why: 'owner-gap open-blocks' });
  });

  test('weight first · no prescription routes to the configured owner', () => {
    const t = rankTopBlocker([
      { kind: 'mail-backlog', count: 40, signal: 'OP 40 unacked', ids: ['OP'] },
      { kind: 'ready-drought', count: 1, signal: 'pipeline 2', ids: [] },
      { kind: 'stale-build', count: 9, signal: 'x', ids: [] },
    ], p, [], NOW);
    expect(t.kind).toBe('ready-drought');
    expect(t).toMatchObject({ route: 'owner', owner: 'DSP', why: 'no prescription', candidates: 3 });
    expect(topBlockerLine(t, 540)).toBe('🎯 Top blocker: ready-drought ×1 — pipeline 2 · owner DSP · since 20:00 · re-check 20:10 · no prescription → DSP');
  });

  test('missing kind owner uses stage A, or reports the gap to ORG-SENSOR', () => {
    const rank = (kind: string) => rankTopBlocker([{ kind, count: 1, signal: 's', ids: [] }], p, [], NOW, loadLiaisonMap());
    expect(rank('needs-assignment')).toMatchObject({ route: 'owner', owner: 'DSP' });
    expect(rank('idle-hands-with-ready-cells')).toMatchObject({ route: 'owner', owner: 'DSP' });
    expect(rank('stale-build')).toMatchObject({ route: 'owner', owner: 'ORG-SENSOR', why: 'owner-gap stale-build' });
    expect(topBlockerLine(rank('mail-backlog'), 540)).toContain('make this the FIRST action');
  });

  test('idle-wake ladder uses the assignment deadline and reaches COS at grace', () => {
    const c = { kind: 'idle-with-work', count: 1, signal: 's', ids: ['HAND-1'] };
    const rank = (age: number, result?: string) => rankTopBlocker([{ ...c, result: result ?? null }], p, [
      { at: new Date(NOW.getTime() - age * 60_000).toISOString(), top: c.kind, route: 'owner', routes: { [c.kind]: 'owner' } },
    ], NOW);
    expect(rank(9)).toMatchObject({ route: 'owner', owner: 'DSP' });
    expect(rank(10)).toMatchObject({ route: 'owner', owner: 'RUN-DOCTOR' });
    expect(rank(10, 'posted 1')).toMatchObject({ route: 'auto', owner: 'DSP' });
    expect(rank(120, 'posted 1')).toMatchObject({ route: 'owner', owner: 'COS' });
    expect(topBlockerLine(rank(120), 540)).toContain('report outcome to OP → COS');
  });

  test('a handler result makes it AUTO; the line carries only the result', () => {
    const c = fedCandidates({ anomalies: [], openBlocks: { total: 12, byOn: { TC: 9, OP: 3 }, line: 'open blocks 12: TC 9 · OP 3' }, throughput: null, results: { 'block-clock': 'sweep released 2' } }, p, NOW);
    const t = rankTopBlocker(c, p, [], NOW);
    expect(topBlockerLine(t, 540)).toBe('🎯 Top blocker: open-blocks ×12 — open blocks 12: TC 9 · OP 3 · ids TC OP · owner OP · since 20:00 · re-check 20:10 · AUTO block-clock: sweep released 2 — handled by the system, no OP action');
  });

  test('throughput: sent/in-flight = AUTO · «would» (nothing sent) = judge owner · stale verdict = not a candidate', () => {
    const row = (sent: number, inflight: number, at = NOW.toISOString()) => ({ at, verdict: 'green-judge', lever: 'L-GREEN-BATCH', signal: '4 cells', actor: 'machine', owner: 'JUD', sent, inflight });
    const r1 = rankTopBlocker(fedCandidates({ anomalies: [], openBlocks: null, throughput: row(0, 2), results: {} }, p, NOW), p, [], NOW);
    expect(r1.route).toBe('auto');
    expect(r1.result).toBe('L-GREEN-BATCH sent 0 · in flight 2 (pulse 11:00Z)');
    const r2 = rankTopBlocker(fedCandidates({ anomalies: [], openBlocks: null, throughput: row(0, 0), results: {} }, p, NOW), p, [], NOW);
    expect(r2).toMatchObject({ route: 'owner', owner: 'JUD' });
    expect(r2.why).toBe('prescription throughput:green-judge produced no result this run');
    const r3 = rankTopBlocker(fedCandidates({ anomalies: [], openBlocks: null, throughput: row(1, 0, '2026-11-29T08:00:00.000Z'), results: {} }, p, NOW), p, [], NOW);
    expect(r3.kind).toBe('none');
  });

  test('grace: an AUTO episode older than auto_grace_min goes to OP and stays', () => {
    const rows: TopLedgerRow[] = [0, 30, 60, 90, 110].map(m => ({ at: new Date(NOW.getTime() - (120 - m) * 60_000).toISOString(), top: 'open-blocks', route: 'auto', routes: { 'open-blocks': 'auto' } }));
    const t = rankTopBlocker([{ kind: 'open-blocks', count: 5, signal: 's', ids: [], result: 'sweep' }], p, rows, NOW);
    expect(t.route).toBe('op');
    expect(t.why).toBe('prescription block-clock has not closed it in 120m (grace 120m)');
    // a gap (a row without the kind) starts a new episode
    const gap: TopLedgerRow[] = [...rows, { at: new Date(NOW.getTime() - 5 * 60_000).toISOString(), top: 'none', route: 'none', routes: {} }];
    expect(rankTopBlocker([{ kind: 'open-blocks', count: 5, signal: 's', ids: [], result: 'sweep' }], p, gap, NOW).route).toBe('auto');
  });

  test('KPI: an episode closes when a row lacks its kind · AUTO only when every row was AUTO', () => {
    const at = (m: number) => new Date(NOW.getTime() + m * 60_000).toISOString();
    const rows: TopLedgerRow[] = [
      { at: at(0), top: 'open-blocks', route: 'auto', routes: { 'open-blocks': 'auto', 'mail-backlog': 'op' } },
      { at: at(5), top: 'open-blocks', route: 'auto', routes: { 'open-blocks': 'auto', 'mail-backlog': 'op' } },
      { at: at(10), top: 'mail-backlog', route: 'op', routes: { 'mail-backlog': 'op' } },
      { at: at(15), top: 'green-judge', route: 'auto', routes: { 'green-judge': 'auto' } },
      { at: at(20), top: 'green-judge', route: 'op', routes: { 'green-judge': 'op' } },
      { at: at(25), top: 'none', route: 'none', routes: {} },
    ];
    expect(topBlockerKpi(rows, new Date(at(30)), 24)).toEqual({ windowH: 24, closed: 3, closedAuto: 1, ratio: 1 / 3 });
    expect(topBlockerKpi([], NOW, 24)).toEqual({ windowH: 24, closed: 0, closedAuto: 0, ratio: null });
  });
});

test('JUDGE-QUEUE-HANDLER-RESULT: the judge butler tick is the judge-queue result — fresh and moving = result · stale or idle = none', () => {
  const now = new Date('2026-12-07T07:40:00.000Z');
  const tick = { at: '2026-12-07T07:28:54.203Z', signed: ['A'], escalated: [], desk: { submitted: 3 }, e4: { tried: 0 } };
  expect(judgeButlerResult(tick, now, 30)).toBe('judge butler tick 07:28Z · signed 1 · desk runs 3 · E4 0 · escalated 0');
  expect(judgeButlerResult({ ...tick, signed: [], desk: { submitted: 0 } }, now, 30)).toBeNull();
  expect(judgeButlerResult(tick, new Date('2026-12-07T08:30:00.000Z'), 30)).toBeNull();
  expect(judgeButlerResult(null, now, 30)).toBeNull();
  expect(judgeButlerResult({ at: 'x', signed: ['A'] }, now, 30)).toBeNull();
});
