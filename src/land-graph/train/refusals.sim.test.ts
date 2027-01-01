// LAND-REFUSAL-PATTERN — the train manager's supervision of the LAND-TRAIN v2 graph (12-06 night replay · synthetic ledgers ·
// expectations are independent literals) ⊕ the R&R lint. Scenes: S1 digest-less receipts flood → receipt → GATE-DESK at once ·
// S2 not halved → COS (60 min) → OP (120 min) · S3 halved → cleared · S4 gcp3 off the ledger → host → reroute (avoid gcp3) ⊕
// GUARDIAN · S5 unmeasured-high moved the same knob 3× without effect → that situation dropped ⊕ hitl to COS · S6 unknown code →
// one brain turn, remembered in the run ledger · S7 ready but zero lands runs counted · host filter never re-admits a dead host.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { parseTrainSituations } from './adapt.js';
import { trainHandlers, type TrainPorts, type TrainRunResult } from './body.js';
import { parseLandTrainPolicy } from './plan.js';
import { actDetail, codeOf, identifyRefusalNext, readyButZeroRuns, superviseRefusals, type Row } from './refusals.js';
import { hostUnavailable } from '../receipt-rehome.js';
import { rankHostsByCapacity } from '../../kit/resource-facts/capacity.js';

const ROOT = resolve(import.meta.dir, '../../..');
const SIT = parseTrainSituations(readFileSync(join(ROOT, 'graphs/land/train-situations.yaml'), 'utf8'));
const T = SIT.refusals!;
const POLICY = parseLandTrainPolicy(readFileSync(join(ROOT, 'graphs/policies/land-train.yaml'), 'utf8'));
const T0 = Date.parse('2026-12-06T01:00:00Z');
// 출처: #42921 — 1분(ms) · 시뮬 시계 단위
const MIN = 60_000;
const UP: Record<string, string> = { 'TRAIN-MANAGER': 'COS', COS: 'OP', OP: 'CROWN' };
const upOf = (id: string) => UP[id] ?? null;

function rows(n: number, fromMs: number, spanMin: number, prs: number, shape: Row): Row[] {
  return Array.from({ length: n }, (_, i) => ({ at: new Date(fromMs + Math.floor((i * spanMin * MIN) / n)).toISOString(), pr: 42800 + (i % prs), head: `h${i % prs}`, ...shape }));
}
const sup = (land: Row[], history: Row[], nowMs: number, extra: Partial<Parameters<typeof superviseRefusals>[0]> = {}) =>
  superviseRefusals({ rows: [...history, ...land], history, t: T, nowMs, accountable: 'TRAIN-MANAGER', upOf, ...extra });
/** what the adapt node writes back for each act (the memory of the next run) */
const asLedger = (acts: ReturnType<typeof sup>['acts'], nowMs: number): Row[] => acts.map(a => ({ at: new Date(nowMs).toISOString(), event: 'train.supervise', ...a }));

test('escalating an open signal keeps the hourly remedy with the category owner and current PRs', () => {
  const past = rows(24, T0 - MIN, 1, 3, { event: 'refused', cls: 'no-receipt' });
  const history = asLedger(sup(past, [], T0).acts, T0);
  const now = T0 + T.escalateAfterMin * MIN;
  const current = rows(24, now - MIN, 1, 1, { event: 'refused', cls: 'no-receipt', pr: 49126 });
  const result = sup(current, history, now);
  expect(result.acts.map(a => [a.act, a.to])).toEqual([['hitl', 'COS']]);
  expect(result.remedies.map(a => [a.code, a.to, a.prIds])).toEqual([['no-receipt', 'GATE-DESK', [49126]]]);
  expect(sup([], history, now).remedies).toEqual([]);
});

describe('codes — structured fields only', () => {
  test('a held draft remains a draft in intake supervision', () => {
    const skipped = Array.from({ length: 24 }, (_, i) => ({ pr: 51000 + i % 3, why: 'held: draft', hold: { by: 'OP' } }));
    const result = sup([{ at: new Date(T0 - MIN).toISOString(), event: 'train.intake-skip', skipped }], [], T0);
    expect(result.now.total).toBe(0);
    expect(result.now.waits).toEqual([expect.objectContaining({ id: 'draft', owner: 'author', count: 3 })]);
  });
  test('an owner hold does not hide a simultaneous review failure', () => {
    const skipped = Array.from({ length: 24 }, (_, i) => ({ pr: 51000 + i % 3, why: 'held: owner', hold: { by: 'OP' }, reviewFail: true }));
    const result = sup([{ at: new Date(T0 - MIN).toISOString(), event: 'train.intake-skip', skipped }], [], T0);
    expect(result.now.total).toBe(24);
    expect(result.acts[0]?.code).toBe('review-must-fix');
  });
  test('an owner hold does not hide structured unreadable or receipt failures', () => {
    for (const [failure, code] of [[{ reason: 'pr-unreadable' }, 'pr-unreadable'], [{ lane: 'receipt' }, 'no-receipt']] as const) {
      const skipped = Array.from({ length: 24 }, (_, i) => ({ pr: 51000 + i % 3, why: 'held: owner', hold: { by: 'OP' }, ...failure }));
      const result = sup([{ at: new Date(T0 - MIN).toISOString(), event: 'train.intake-skip', skipped }], [], T0);
      expect(result.now.total).toBe(24);
      expect(result.acts[0]?.code).toBe(code);
    }
  });
  test('cls · event · event:verdict · host token', () => {
    expect(codeOf({ event: 'decision', action: 'wait', cls: 'review-required' }, T)).toEqual({ code: 'review-required', host: null });
    expect(codeOf({ event: 'decision', action: 'land', cls: 'ready' }, T)).toBeNull();
    expect(codeOf({ event: 'train.check', verdict: 'unmeasured' }, T)).toEqual({ code: 'train.check:unmeasured', host: null });
    expect(codeOf({ event: 'train.shard', verdict: 'green', host: 'msb1' }, T)).toBeNull();
    expect(codeOf({ event: 'decision', action: 'wait', cls: 'focused-unreadable', why: 'focused raw unreadable · host-unavailable gcp3 (not in hosts.pregate)' }, T))
      .toEqual({ code: 'host-unavailable', host: 'gcp3' });
    expect(codeOf({ event: 'train.stack-retarget-failed' }, T)).toBeNull();
    // A flattened intake skip carries the queue reason on cls. The audit treats overlap as a wait.
    expect(codeOf({ event: 'train.intake-skip', cls: 'overlap', why: 'train composition: overlap' }, T)).toEqual({ code: 'overlap', host: null });
    expect(codeOf({ event: 'train.intake-skip', why: 'state MERGED' }, T)).toBeNull();
    expect(codeOf({ event: 'train.intake-skip', why: 'state CLOSED' }, T)).toBeNull();
    expect(codeOf({ event: 'train.intake-skip', why: 'draft' }, T)).toEqual({ code: 'draft', host: null });
    // FAIL-STRUCT-B27946AC1F99AD8AB003-3213: an explicit hold is an administrative stop, not a fixable refusal.
    expect(codeOf({ event: 'decision', action: 'hold', cls: 'held', why: 'held (land-hold by OP) — explicit hold, never auto-readied or landed; remove the mark to release' }, T)).toBeNull();
    // real refusals still count — the skip must not weaken the refusal ratchet
    expect(codeOf({ event: 'decision', action: 'wait', cls: 'review-fail' }, T)).toEqual({ code: 'review-fail', host: null });
  });
  test('green intake owner holds are informational and never create supervisor work', () => {
    const land = rows(24, T0 - MIN, 1, 3, { event: 'train.green-intake-skip', why: 'held' });
    const result = sup(land, [], T0);
    expect(result.now.total).toBe(0);
    expect(result.acts).toEqual([]);
    expect(result.remedies).toEqual([]);
  });
  test('state MERGED and state CLOSED in train.intake-skip are not unclassified refusals', () => {
    const skipped = Array.from({ length: 24 }, (_, i) => ({
      pr: 48920 + (i % 6),
      why: i % 5 === 0 ? 'state CLOSED' : 'state MERGED',
    }));
    const envelope: Row = { at: new Date(T0 - MIN).toISOString(), event: 'train.intake-skip', skipped };
    const s = sup([envelope], [], T0);
    expect(s.now.total).toBe(0);
    expect(s.now.top).toEqual([]);
    expect(s.acts).toEqual([]);
  });
  test('an overlap defer is a train-queue wait, not an unclassified refusal', () => {
    const skipped = Array.from({ length: 23 }, (_, i) => ({ pr: 48873 + (i % 8), reason: 'overlap', why: 'train composition: overlap' }));
    const envelope: Row = { at: new Date(T0 - MIN).toISOString(), event: 'train.intake-skip', skipped };
    const s = sup([envelope], [], T0);
    expect(s.now.total).toBe(0);
    expect(s.now.top.map(x => x.code)).not.toContain('overlap');
    expect(s.now.top.map(x => x.code)).not.toContain('train.intake-skip');
    expect(s.acts.filter(a => a.category === 'unclassified-refusal')).toEqual([]);
    expect(s.now.waits.some(w => w.id === 'train-queue' && w.count === 8)).toBe(true);
  });
  test('state MERGED/CLOSED and un-reasoned intake-skip rows never collapse into unclassified-refusal train.intake-skip', () => {
    const envelope: Row = {
      at: new Date(T0 - MIN).toISOString(),
      event: 'train.intake-skip',
      skipped: [
        ...Array.from({ length: 25 }, (_, i) => ({ pr: 49000 + (i % 12), why: 'state MERGED' })),
        { pr: 49100, why: 'state CLOSED' },
        { pr: 49101, why: 'draft' },
        { pr: 49102, why: 'no same-head GREEN receipt @abcd1234', lane: 'receipt' },
      ],
    };
    const s = sup([envelope], [], T0);
    expect(s.now.top.map(x => x.code)).not.toContain('train.intake-skip');
    expect(s.acts.filter(a => a.category === 'unclassified-refusal')).toEqual([]);
    expect(s.now.top.map(x => [x.code, x.count])).toEqual([['no-receipt', 1]]);
    expect(s.now.waits.some(w => w.id === 'draft' && w.count === 1)).toBe(true);
  });
});

describe('12-06 night replay — supervision acts', () => {
  test('S1 · S2 · S3 — GATE-DESK at once · COS after 60 min · OP after 120 min · halved → cleared', () => {
    let land = rows(600, T0 - 60 * MIN, 60, 25, { event: 'receipt.security-repair', why: 'Receipt source could not be verified' });
    let history: Row[] = [];
    const s1 = sup(land, history, T0);
    expect(s1.acts.map(a => [a.act, a.to, a.category])).toEqual([['repair', 'GATE-DESK', 'receipt']]);
    expect(s1.kpi.land_regate_same_identity).toBe(575);   // 25 identities × 24 rows each · identity_repeat_max 1 → 25 × 23
    history = [...history, ...asLedger(s1.acts, T0)];

    land = [...land, ...rows(600, T0, 60, 25, { event: 'receipt.security-repair' })];
    expect(sup(land, history, T0 + 30 * MIN).acts).toEqual([]);            // the hour has not passed — no second line
    const s3 = sup(land, history, T0 + 61 * MIN);
    expect(s3.acts.map(a => [a.act, a.to, a.step])).toEqual([['hitl', 'COS', 1]]);
    expect(s3.kpi.land_refusal_top1_cleared_1h).toBe(0);
    history = [...history, ...asLedger(s3.acts, T0 + 61 * MIN)];

    land = [...land, ...rows(600, T0 + 60 * MIN, 61, 25, { event: 'receipt.security-repair' })];
    const s4 = sup(land, history, T0 + 121 * MIN);
    expect(s4.acts.map(a => [a.act, a.to, a.step])).toEqual([['hitl', 'OP', 2]]);
    history = [...history, ...asLedger(s4.acts, T0 + 121 * MIN)];

    land = rows(10, T0 + 240 * MIN, 59, 5, { event: 'receipt.security-repair' });
    const s5 = sup(land, history, T0 + 300 * MIN);
    expect(s5.acts.map(a => [a.act, a.code, a.reason])).toEqual([['cleared', 'receipt.security-repair', '600 → 10']]);
  });

  test('S2b — stuck at the top step: after its window the pattern expires so a new top-1 is supervised', () => {
    const land = rows(600, T0 + 120 * MIN, 61, 25, { event: 'receipt.security-repair' });
    const history: Row[] = [
      { at: new Date(T0).toISOString(), event: 'train.supervise', act: 'repair', code: 'receipt.security-repair', category: 'receipt', step: 0, count: 600 },
      { at: new Date(T0 + 61 * MIN).toISOString(), event: 'train.supervise', act: 'hitl', code: 'receipt.security-repair', category: 'receipt', step: 1 },
      { at: new Date(T0 + 121 * MIN).toISOString(), event: 'train.supervise', act: 'hitl', code: 'receipt.security-repair', category: 'receipt', step: 2 },
    ];
    const s = sup(land, history, T0 + 181 * MIN);
    expect(s.acts.map(a => [a.act, a.to])).toEqual([['cleared', null], ['repair', 'GATE-DESK']]);
  });

  test('S4 — gcp3 off the ledger: host category → reroute (avoid gcp3) to GUARDIAN', () => {
    const land = rows(45, T0 - 60 * MIN, 60, 9, { event: 'decision', action: 'wait', cls: 'focused-unreadable', why: 'focused raw unreadable · host-unavailable gcp3 (not in hosts.pregate)' });
    const s = sup(land, [], T0);
    expect(s.acts.map(a => [a.act, a.to, a.category])).toEqual([['reroute', 'GUARDIAN', 'host']]);
    expect(s.avoidHosts).toEqual(['gcp3']);
  });

  test('S5 — a knob moved 3× in the hour without effect is dropped ⊕ one hitl («the knob is not the cause»)', () => {
    const history: Row[] = [0, 10, 20].map(m => ({ at: new Date(T0 - (50 - m) * MIN).toISOString(), event: 'train.adapt', situation: 'unmeasured-high', knob: 'train.target_green', from: 0.8, to: 0.85, signal: 0.8 }));
    const pending = [{ situation: 'unmeasured-high', knob: 'train.target_green' as const, from: 0.8, to: 0.85, reason: 'r', signal: 0.87 }];
    const s = sup([], history, T0, { pendingAdjust: pending });
    expect(s.droppedSituations).toEqual(['unmeasured-high']);
    expect(s.acts.map(a => [a.act, a.to, a.code])).toEqual([['hitl', 'COS', 'situation:unmeasured-high']]);
    // the same hour again: still dropped, no second hitl line
    const again = sup([], [...history, ...asLedger(s.acts, T0)], T0 + 5 * MIN, { pendingAdjust: pending });
    expect(again.droppedSituations).toEqual(['unmeasured-high']);
    expect(again.acts).toEqual([]);
  });

  test('S7 — ready but zero: consecutive runs that carried cars and landed none', () => {
    const done = (landed: number[], sentBack: number[]) => ({ event: 'train.done', landed, culprits: [], sentBack, human: [] });
    expect(readyButZeroRuns([done([1], []), done([], [2]), done([], []), done([], [3])])).toBe(2);
  });
});

describe('S6 — inside the v2 graph: the adapt node supervises (brain learns an unknown code once · drop · reroute)', () => {
  function ports(history: Row[], land: Row[], brain: string[]) {
    const ledger: Row[] = []; const posts: { to: string | null; detail: string }[] = []; const kpis: Record<string, number>[] = [];
    const p = {
      now: () => T0, ledger: (e: Row) => { ledger.push(e); }, history: () => history, situations: () => SIT,
      brain: async (prompt: string) => { brain.push(prompt); return 'host'; },
      supervise: { accountable: 'TRAIN-MANAGER', rows: () => land, upOf, post: (a: { to: string | null }, detail: string) => { posts.push({ to: a.to, detail }); return `sig:${posts.length}`; }, kpi: (k: Record<string, number>) => { kpis.push(k); } },
    } as unknown as TrainPorts;
    return { p, ledger, posts, kpis };
  }
  const out = (): TrainRunResult => ({ status: '', path: [], runId: undefined, trains: [], landed: [], culprits: [], sentBack: [], deferred: [], human: [], adjustments: [], speculation: { started: 0, kept: 0, discarded: 0 }, kpis: {} } as unknown as TrainRunResult);

  test('landing refusal table gaps: stale head · decide budget · wrong owner · unknown code reach their repair owners', async () => {
    const cases = [
      { cls: 'stale-head', category: 'receipt', owner: 'GATE-DESK' },
      { cls: 'decide-budget', category: 'judge', owner: 'REVIEW-LOOP' },
      { cls: 'owner-misassigned', category: 'land', owner: 'TRAIN-MANAGER' },
    ];
    for (const { cls, category, owner } of cases) {
      const land = rows(40, T0 - 60 * MIN, 60, 8, { event: 'refused', cls });
      expect(sup(land, [], T0).acts.map(a => [a.code, a.category, a.to, a.act])).toEqual([[cls, category, owner, 'repair']]);
    }
    const land = rows(40, T0 - 60 * MIN, 60, 8, { event: 'refused', cls: 'unlisted-refusal' });
    const brain: string[] = [];
    const w = ports([], land, brain);
    await trainHandlers([], w.p, POLICY, out())['land-train-adapt']!({} as never);
    expect(brain).toHaveLength(1);
    expect(w.ledger.filter(e => e.event === 'train.supervise').map(e => [e.act, e.code, e.to ?? null])).toEqual([
      ['learn', 'unlisted-refusal', null], ['reroute', 'unlisted-refusal', 'GUARDIAN'],
    ]);
  });

  test('unknown code → one brain turn → learn line · its category acts · next run asks no brain', async () => {
    const land = rows(40, T0 - 60 * MIN, 60, 8, { event: 'decision', action: 'wait', cls: 'brand-new-reason' });
    const brain: string[] = [];
    const w = ports([], land, brain);
    await trainHandlers([], w.p, POLICY, out())['land-train-adapt']!({} as never);
    expect(brain.length).toBe(1);
    expect(w.ledger.filter(e => e.event === 'train.supervise').map(e => [e.act, e.category, e.to ?? null])).toEqual([['learn', 'host', null], ['reroute', 'host', 'GUARDIAN']]);
    expect(w.posts.map(x => x.to)).toEqual(['GUARDIAN']);
    expect(w.kpis.length).toBe(1);
    const w2 = ports(w.ledger.map(e => ({ at: new Date(T0).toISOString(), ...e })), land, brain);
    await trainHandlers([], w2.p, POLICY, out())['land-train-adapt']!({} as never);
    expect(brain.length).toBe(1);
  });
});

describe('host filter — the ledger decides', () => {
  test('unknown · retired · unhealthy · reserved never reach a pick', () => {
    const ledger = [{ host: 'msb1', health: 'healthy' as const, note: null }, { host: 'old', health: 'healthy' as const, note: null, state: 'retired' }];
    expect(hostUnavailable('gcp3', ledger, { unknown: 'rule-out' })).toBe('host-unavailable gcp3 (not in ledger)');
    expect(hostUnavailable('gcp3', ledger)).toBeNull();   // receipt reading keeps aliases readable
    expect(hostUnavailable('old', ledger)).toBe('host-unavailable old (registry retired)');
    expect(hostUnavailable('msb1', ledger)).toBeNull();
    const r = rankHostsByCapacity([{ host: 'gcp3', health: 'unhealthy' }, { host: 'msb1', health: 'reserved' }], { minFreeCores: 2, maxLoadPerCpu: 0.9, maxFactAgeMin: 10 }, T0);
    expect(r.ordered).toEqual([]);
  });
});

describe('R&R lint — situations table · liaison map · routing · KPIs agree', () => {
  const map = parse(readFileSync(join(ROOT, 'graphs/policies/liaison-map.yaml'), 'utf8')) as { actors: Record<string, unknown>; rnr: { domains: Record<string, { A: string; R: string[]; C?: string[]; kpis?: string[] }> } };
  const dom = map.rnr.domains['착지-거절꼴']!;
  test('every category R is an R of 착지-거절꼴 and an actor · A = the graph supervisor', () => {
    expect(dom.A).toBe('TRAIN-MANAGER');
    expect(SIT.supervisor).toBe('loop:train-manager@1');
    for (const c of Object.values(T.categories)) { expect(dom.R).toContain(c.r); expect(Object.keys(map.actors)).toContain(c.r); }
    for (const c of T.crossCheck) expect(dom.C ?? []).toContain(c);
  });
  test('decision kind · agent KPIs', () => {
    const dr = parse(readFileSync(join(ROOT, 'graphs/policies/decision-routing.yaml'), 'utf8')) as { kinds: Record<string, { owner: string; domain: string }> };
    expect(dr.kinds['land-refusal-pattern']).toMatchObject({ owner: 'TRAIN-MANAGER', domain: '착지-거절꼴' });
    const agent = parse(readFileSync(join(ROOT, 'graphs/loop-agents/train-manager/agent.yaml'), 'utf8')) as { kpis: { name: string }[] };
    for (const k of dom.kpis ?? []) expect(agent.kpis.map(x => x.name)).toContain(k);
  });
});

describe('edges added 12-06 10:1x — the night\'s other shapes ⊕ the land-repair organ hand-off', () => {
  test('slot probe unmeasured on every macOS gate host → the checker (code · TC), never «avoid every host»', () => {
    const land = [
      ...rows(30, T0 - 60 * MIN, 60, 6, { event: 'train.shard', verdict: 'unmeasured', host: 'msb1' }),
      ...rows(30, T0 - 60 * MIN, 60, 6, { event: 'train.shard', verdict: 'unmeasured', host: 'mbp' }),
    ];
    const s = sup(land, [], T0);
    expect(s.acts.map(a => [a.act, a.to, a.category])).toEqual([['repair', 'TC', 'code']]);
    expect(s.avoidHosts).toEqual([]);
    expect(s.acts[0]!.reason).toContain('on 2 hosts at once — the checker, not the hosts');
    expect(s.acts[0]!.organ).toBe('land-repair');
  });
  test('receipt carry «no merge-base» flood → receipt · GATE-DESK (no organ — the desk re-issues)', () => {
    const land = rows(80, T0 - 60 * MIN, 60, 20, { event: 'receipt.unmeasured', kind: 'pregate-green', why: 'old: no merge-base with main' });
    const s = sup(land, [], T0);
    expect(s.acts.map(a => [a.act, a.to, a.category, a.organ])).toEqual([['repair', 'GATE-DESK', 'receipt', null]]);
  });
  test('organ hand-off: a code-category act names its PRs → the land-repair organ units · cleared drops them', async () => {
    const { supervisedUnits } = await import('./refusals.js');
    const line = (o: Row) => JSON.stringify({ event: 'train.supervise', ...o });
    const txt = [
      line({ at: '2026-12-06T01:00:00.000Z', act: 'repair', code: 'train.shard:unmeasured', category: 'code', organ: 'land-repair', prIds: [42895, 42913] }),
      line({ at: '2026-12-06T01:00:00.000Z', act: 'repair', code: 'receipt.security-repair', category: 'receipt', organ: null, prIds: [42889] }),
      line({ at: '2026-12-06T02:01:00.000Z', act: 'hitl', code: 'train.shard:unmeasured', category: 'code', step: 1 }),
      'torn {',
    ].join('\n');
    expect(supervisedUnits(txt, 'land-repair')).toEqual([{ id: '42895', since: '2026-12-06T02:01:00.000Z' }, { id: '42913', since: '2026-12-06T02:01:00.000Z' }]);
    const cleared = `${txt}\n${line({ at: '2026-12-06T03:00:00.000Z', act: 'cleared', code: 'train.shard:unmeasured', category: 'code' })}`;
    expect(supervisedUnits(cleared, 'land-repair')).toEqual([]);
  });
});

describe('review FAIL fixes (12-06 11:xx)', () => {
  test('reroute holds on every run while the pattern is open · cleared = the host comes back', () => {
    const land = rows(45, T0 - 60 * MIN, 60, 9, { event: 'decision', action: 'wait', cls: 'focused-unreadable', why: 'focused raw unreadable · host-unavailable wk-dead (unhealthy)' });
    const s1 = sup(land, [], T0);
    expect(s1.avoidHosts).toEqual(['wk-dead']);
    const history = asLedger(s1.acts, T0);
    const s2 = sup([...land, ...rows(45, T0, 20, 9, { event: 'decision', action: 'wait', cls: 'focused-unreadable', why: 'host-unavailable wk-dead (unhealthy)' })], history, T0 + 20 * MIN);
    expect(s2.acts).toEqual([]);
    expect(s2.avoidHosts).toEqual(['wk-dead']);
    const s3 = sup(rows(2, T0 + 70 * MIN, 5, 1, { event: 'decision', action: 'wait', cls: 'focused-unreadable', why: 'host-unavailable wk-dead (unhealthy)' }), history, T0 + 80 * MIN);
    expect(s3.acts.map(a => a.act)).toEqual(['cleared']);
    expect(s3.avoidHosts).toEqual([]);
  });

  test('a spent re-gate (identity-spent) is still a refusal the supervisor counts → receipt · GATE-DESK', () => {
    const land = rows(30, T0 - 60 * MIN, 60, 5, { event: 'decision', action: 'wait', cls: 'focused-unreadable', why: 'focused raw unreadable · re-gate identity:42800:h0 already identity-spent (desk retries spent)' });
    expect(sup(land, [], T0).acts.map(a => [a.act, a.to, a.category])).toEqual([['repair', 'GATE-DESK', 'receipt']]);
  });

  test('all-busy fallback keeps unknown hosts (an unreadable ledger never empties the check hosts) · drops unhealthy/reserved', () => {
    const pol = { minFreeCores: 2, maxLoadPerCpu: 0.9, maxFactAgeMin: 10 };
    expect(rankHostsByCapacity([{ host: 'a', health: 'unknown' }, { host: 'b', health: 'unhealthy' }], pol, T0).ordered).toEqual(['a']);
  });
});

describe('the brain answers «unknown»: remembered, never asked twice', () => {
  test('unknown answer → learn line (category unknown) · the next run asks no brain', async () => {
    const land = rows(40, T0 - 60 * MIN, 60, 8, { event: 'decision', action: 'wait', cls: 'odd-reason' });
    const prompts: string[] = []; const ledger: Row[] = [];
    const mk = (history: Row[]) => ({
      now: () => T0, ledger: (e: Row) => { ledger.push({ at: new Date(T0).toISOString(), ...e }); }, history: () => history, situations: () => SIT,
      brain: async (p: string) => { prompts.push(p); return 'no idea'; },
      supervise: { accountable: 'TRAIN-MANAGER', rows: () => land, upOf, post: () => 'sig', kpi: () => {} },
    } as unknown as TrainPorts);
    const out = () => ({ adjustments: [] } as unknown as TrainRunResult);
    await trainHandlers([], mk([]), POLICY, out())['land-train-adapt']!({} as never);
    expect(ledger.filter(e => e.act === 'learn').map(e => e.category)).toEqual(['unknown']);
    await trainHandlers([], mk([...ledger]), POLICY, out())['land-train-adapt']!({} as never);
    expect(prompts.length).toBe(1);
  });
});

describe('LAND-REFUSAL-TOPN — the top 3 patterns each go to their own R · tsc-timeout refined by its reason', () => {
  test('12-06 live: 1st receipt.security-repair → GATE-DESK AND 2nd tsc-timeout (no reason, no host) → TC — both on the first run', () => {
    const land = [
      ...rows(119, T0 - 60 * MIN, 60, 39, { event: 'receipt.security-repair', why: 'Receipt source could not be verified' }),
      ...rows(24, T0 - 60 * MIN, 60, 7, { event: 'refused', cls: 'tsc-timeout', why: 'STOP tsc-preflight rc=2 (land-enqueue 와 같은 main-delta 타입검사)' }),
    ];
    const s = sup(land, [], T0);
    expect(s.acts.map(a => [a.act, a.to, a.code, a.reason.split(' of ')[0]])).toEqual([
      ['repair', 'GATE-DESK', 'receipt.security-repair', 'top-1'],
      ['repair', 'TC', 'tsc-timeout', 'top-2'],
    ]);
    // the next run: both open, nothing new · the 2nd clears on its own
    const history = asLedger(s.acts, T0);
    expect(sup(land, history, T0 + 10 * MIN).acts).toEqual([]);
    const later = [...rows(119, T0, 60, 39, { event: 'receipt.security-repair' }), ...rows(2, T0 + 50 * MIN, 5, 1, { event: 'refused', cls: 'tsc-timeout' })];
    expect(sup(later, history, T0 + 61 * MIN).acts.map(a => [a.act, a.code])).toEqual([['hitl', 'receipt.security-repair'], ['cleared', 'tsc-timeout']]);
  });

  test('reason tokens: slots-unmeasured / runner stale → the checker (TC) · no-free-slot → the hosts (GUARDIAN)', () => {
    const tsc = (why: string) => codeOf({ event: 'refused', cls: 'tsc-timeout', why }, T)!.code;
    expect(tsc('STOP tsc-preflight rc=2 · reason=slots-unmeasured')).toBe('tsc-timeout:slots-unmeasured');
    expect(tsc('STOP tsc-preflight rc=2 · reason=no-free-slot waited=120s runner=stale(land-checks-remote.ts)')).toBe('tsc-timeout:runner-stale');
    expect(tsc('STOP tsc-preflight rc=2 · reason=no-free-slot waited=120s')).toBe('tsc-timeout:no-free-slot');
    // only listed codes, only known values
    expect(tsc('STOP tsc-preflight rc=2 · runner=fresh reason=no-free-slot')).toBe('tsc-timeout:no-free-slot');
    expect(tsc('STOP tsc-preflight rc=2 · reason=something-new')).toBe('tsc-timeout');
    expect(codeOf({ event: 'decision', action: 'wait', cls: 'review-required', why: 'reason=no-free-slot runner=stale(x)' }, T)!.code).toBe('review-required');
    expect(codeOf({ event: 'receipt.security-repair', why: 'reason=slots-unmeasured' }, T)!.code).toBe('receipt.security-repair');
    const cat = (why: string) => sup(rows(30, T0 - 60 * MIN, 60, 5, { event: 'refused', cls: 'tsc-timeout', why }), [], T0).acts.map(a => [a.to, a.category]);
    expect(cat('reason=slots-unmeasured')).toEqual([['TC', 'code']]);
    expect(cat('reason=no-free-slot waited=120s')).toEqual([['GUARDIAN', 'host']]);
  });
});

describe('LANDING-REFUSAL-TABLE-GAPS — the four empty rows get a prescription with the right owner', () => {
  const flood = (shape: Row) => rows(30, T0 - 60 * MIN, 60, 5, shape);
  test('stale-head → GATE-DESK · decide-budget → REVIEW-LOOP · owner-misassigned → TRAIN-MANAGER', () => {
    expect(sup(flood({ event: 'decision', action: 'wait', cls: 'stale-head' }), [], T0).acts.map(a => [a.to, a.category, a.code]))
      .toEqual([['GATE-DESK', 'receipt', 'stale-head']]);
    expect(sup(flood({ event: 'decision', action: 'wait', cls: 'decide-budget' }), [], T0).acts.map(a => [a.to, a.category]))
      .toEqual([['REVIEW-LOOP', 'judge']]);
    expect(sup(flood({ event: 'decision', action: 'wait', cls: 'owner-misassigned' }), [], T0).acts.map(a => [a.to, a.category, a.organ]))
      .toEqual([['TRAIN-MANAGER', 'land', 'land-repair']]);
  });
  test('tsc memory-short → TC · ratchet-mismatch → GATE-DESK · main-baseline-red → TC', () => {
    expect(codeOf({ event: 'refused', cls: 'tsc-timeout', why: 'STOP tsc-preflight rc=2 · reason=memory-short' }, T)!.code)
      .toBe('tsc-timeout:memory-short');
    expect(sup(flood({ event: 'refused', cls: 'tsc-timeout', why: 'reason=memory-short' }), [], T0).acts.map(a => [a.to, a.code]))
      .toEqual([['TC', 'tsc-timeout:memory-short']]);
    expect(sup(flood({ event: 'decision', action: 'wait', cls: 'ratchet-mismatch' }), [], T0).acts.map(a => [a.to, a.category]))
      .toEqual([['GATE-DESK', 'receipt']]);
    expect(sup(flood({ event: 'decision', action: 'wait', cls: 'main-baseline-red' }), [], T0).acts.map(a => [a.to, a.category]))
      .toEqual([['TC', 'code']]);
  });
  test('an unknown code is an unclassified-refusal incident to TRAIN-MANAGER carrying the raw code', () => {
    const s = sup(flood({ event: 'decision', action: 'wait', cls: 'brand-new-reason' }), [], T0);
    expect(s.acts.map(a => [a.act, a.to, a.category, a.code])).toEqual([['repair', 'TRAIN-MANAGER', 'unclassified-refusal', 'brand-new-reason']]);
    expect(s.acts[0]!.reason.startsWith('unclassified-refusal brand-new-reason')).toBe(true);
    expect(s.acts[0]!.next?.owner).toBe('TRAIN-MANAGER');
    expect(s.acts[0]!.next?.requiredChange).toContain('triage unclassified refusal brand-new-reason');
  });
});

describe('LAND-REPAIR-42858-2 — refusal next names the blocker and required change', () => {
  test('repair · reroute · multi-host checker · unknown · hitl escalation all identify owner, blocker, and requiredChange', () => {
    const receiptLand = rows(25, T0 - 60 * MIN, 60, 4, { event: 'receipt.security-repair', why: 'Receipt source could not be verified' });
    const sReceipt = sup(receiptLand, [], T0);
    expect(sReceipt.acts[0]!.next).toEqual({
      owner: 'GATE-DESK',
      blocker: 'receipt.security-repair (25×/4PR · prs=#42800,#42801,#42802,#42803): Receipt source could not be verified',
      requiredChange: 'repair receipt verification/re-issuance in gate-desk for receipt.security-repair (PRs #42800,#42801,#42802,#42803)',
    });
    const detail = actDetail(sReceipt.acts[0]!, 'TRAIN-MANAGER', sReceipt.now, T.topN);
    expect(detail).toContain('차단 receipt.security-repair (25×/4PR');
    expect(detail).toContain('필요 변경 repair receipt verification/re-issuance in gate-desk');

    const hostLand = rows(30, T0 - 60 * MIN, 60, 5, { event: 'decision', action: 'wait', cls: 'focused-unreadable', why: 'focused raw unreadable · host-unavailable gcp3 (not in hosts.pregate)' });
    const sHost = sup(hostLand, [], T0);
    expect(sHost.acts[0]!.next).toMatchObject({ owner: 'GUARDIAN' });
    expect(sHost.acts[0]!.next!.blocker).toContain('host-unavailable');
    expect(sHost.acts[0]!.next!.blocker).toContain('hosts=gcp3');
    expect(sHost.acts[0]!.next!.requiredChange).toContain('exclude/reroute host(s) gcp3');

    const multiHostLand = [
      ...rows(15, T0 - 60 * MIN, 60, 4, { event: 'train.shard', verdict: 'unmeasured', host: 'msb1', detail: 'slot probe linux-only' }),
      ...rows(15, T0 - 60 * MIN, 60, 4, { event: 'train.shard', verdict: 'unmeasured', host: 'mbp', detail: 'slot probe linux-only' }),
    ];
    const sCode = sup(multiHostLand, [], T0);
    expect(sCode.acts[0]!.next!.owner).toBe('TC');
    expect(sCode.acts[0]!.next!.blocker).toContain('train.shard:unmeasured');
    expect(sCode.acts[0]!.next!.requiredChange).toContain('fix checker/ratchet failure for train.shard:unmeasured via land-repair');

    const sHitl = sup(
      rows(25, T0, 60, 4, { event: 'receipt.security-repair', why: 'Receipt source could not be verified' }),
      asLedger(sReceipt.acts, T0),
      T0 + 61 * MIN,
    );
    expect(sHitl.acts[0]!.next!.owner).toBe('COS');
    expect(sHitl.acts[0]!.next!.blocker).toContain('not halved in 60 min (25 → 24)');
    expect(sHitl.acts[0]!.next!.requiredChange).toContain('escalate step 1 to COS (GATE-DESK/receipt unresolved)');

    const sCleared = sup(rows(2, T0 + 120 * MIN, 5, 1, { event: 'receipt.security-repair' }), asLedger(sReceipt.acts, T0), T0 + 130 * MIN);
    expect(sCleared.acts[0]!.act).toBe('cleared');
    expect(sCleared.acts[0]!.next).toBeUndefined();

    expect(identifyRefusalNext({
      act: 'repair', code: 'mystery-gate', category: 'unknown', to: 'TRAIN-MANAGER', step: 0,
      count: 20, prs: 3, hosts: [], prIds: [101, 102], reason: 'top-1 of 20 refusals in 60 min',
    })).toEqual({
      owner: 'TRAIN-MANAGER',
      blocker: 'mystery-gate (20×/3PR · prs=#101,#102): top-1 of 20 refusals in 60 min',
      requiredChange: 'triage unclassified refusal mystery-gate, assign category owner, and resolve blocker (PRs #101,#102)',
    });
  });

  test('knob hitl next names the stagnant knob blocker and required remediation', () => {
    const history: Row[] = [0, 10, 20].map(m => ({ at: new Date(T0 - (50 - m) * MIN).toISOString(), event: 'train.adapt', situation: 'unmeasured-high', knob: 'train.target_green', from: 0.8, to: 0.85, signal: 0.8 }));
    const pending = [{ situation: 'unmeasured-high', knob: 'train.target_green' as const, from: 0.8, to: 0.85, reason: 'r', signal: 0.87 }];
    const s = sup([], history, T0, { pendingAdjust: pending });
    expect(s.acts[0]!.next).toEqual({
      owner: 'COS',
      blocker: 'situation:unmeasured-high: train.target_green adjusted 3× in 60 min without effect (signal 0.8 → 0.87) — the knob is not the cause',
      requiredChange: 'stop ineffective situation:unmeasured-high knob adjustment and remediate the underlying blocker keeping signal elevated',
    });
  });
});
