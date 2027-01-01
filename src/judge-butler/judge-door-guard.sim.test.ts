// JUDGE-REJECT-TO-DOOR-GUARD — E4 synthetic scene (test universe · in-memory board · the real butler memory under a temp root ·
// the SAME runTick / makeCommands as live). Per refusal reason, 3 events:
//   no-receipt — a sim-shaped criterion and no sim world receipt for the PR head (live: «… 영수 없음» ≈ 4,000 cases)
//   unmet      — the PR head's sim runs regress (live: «시뮬 영수 미충족 — 장면 X regression» ≈ 1,300 cases)
//   empty      — an empty sign request at the door (voice / command)
// The same world is run with the door OFF (doorHoldMs 0 = the pre-door behaviour) and ON; every count is printed as one
// `JUDGE-DOOR {json}` line (the raw output). Expectations are literals.
//
// run: bun test src/judge-butler/judge-door-guard.sim.test.ts
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimSummaryIn } from '../kit/requirement-judge/sim-evidence.js';
import type { PrCellBinding } from '../land-graph/cell-link.js';
import { makeCommands } from './agent.js';
import { runTick, type ButlerPorts, type ButlerView } from './body.js';
import type { CellIn, PrFacts } from './done-when.js';
import { fileMemory } from './memory.js';
import { doorReasonOf } from '../kit/judge-door/index.js';

const out = (event: string, data: Record<string, unknown>): void => console.log(`JUDGE-DOOR ${JSON.stringify({ event, ...data })}`);
const SM = 'SM-GH-MIRROR-STALE-FALLBACK';
const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const TICK_MIN = 5; const TICKS = 12; // one hour of live ticks (the butler's loop runs every ~5 min)
const HOLD_MS = 60 * 60_000;           // = the self-run retry window (e4_retry_min 60)
const head = (n: number): string => n.toString(16).padStart(2, '0').repeat(20);
type Engine = 'legacy' | 'graph';
const rec = (scene: string, engine: Engine, seed: number, verdict: string) =>
  ({ world: 'smart-merge', scenario: scene, engine, seed, expected: 'green', actual: verdict === 'pass' ? 'pass' : 'fail', verdict, diffFirstLine: null, observedReason: verdict === 'pass' ? null : 'head-only-break', dir: 'd', wallMs: 1 });
const runs = (pr: number, h: string, verdict: string): SimSummaryIn[] =>
  [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${h.slice(0, 12)}-s${seed}-${SM}`, summary: { scenarios: (['legacy', 'graph'] as const).map(e => rec(SM, e, seed, verdict)) } })) as never;
const declares = (id: string): PrCellBinding => ({ declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] });

function world(doorHoldMs: number) {
  const root = mkdtempSync(join(tmpdir(), `judge-door-${doorHoldMs}-`));
  const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>(); let summaries: SimSummaryIn[] = [];
  const add = (id: string, pr: number, regress: boolean) => {
    const h = head(pr % 250);
    cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: `장면 ${SM} seed 1~5 × legacy/graph`, updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
    facts.set(pr, { pr, merged: true, landedHead: h, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: declares(id),
      receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } });
    if (regress) summaries.push(...runs(pr, h, 'regression'));
  };
  for (let i = 1; i <= 3; i++) add(`NR-${i}`, 41200 + i, false); // no-receipt
  for (let i = 1; i <= 3; i++) add(`UN-${i}`, 41210 + i, true);  // unmet (regression)
  let nowMs = T0;
  const memory = fileMemory(root);
  const ports = (): ButlerPorts => ({
    memory, merged: new Set(facts.keys()), doorHoldMs,
    sign(id, evidence, expected, attribution) {
      const c = cells.get(id)!;
      if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
      cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
    },
    readCell: id => cells.get(id) ?? null,
    freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }),
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    simSummaries: () => summaries,
    simSourceAt: (sha, path, pr) => sha === facts.get(pr)?.landedHead && path === 'src/ux-sim/sim-world/smart-merge/scenarios.ts'
      ? readFileSync(join(import.meta.dir, '../../', path), 'utf8') : null,
  });
  const view = (): ButlerView => ({ now: new Date(nowMs), version: '0.4.2', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] });
  const cases = (): Array<{ kind: string; subject: string; why: string }> =>
    (existsSync(join(memory.root, 'cases.jsonl')) ? readFileSync(join(memory.root, 'cases.jsonl'), 'utf8') : '').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter((c: { kind: string }) => c.kind === 'sign-refused' || c.kind === 'door-block');
  return { root, cells, facts, ports, view, cases, tick: () => runTick(view(), ports()), advance: () => { nowMs += TICK_MIN * 60_000; }, setSummaries: (s: SimSummaryIn[]) => { summaries = s; }, summaries: () => summaries };
}

async function hour(doorHoldMs: number) {
  const w = world(doorHoldMs);
  const reports = [];
  for (let t = 0; t < TICKS; t++) { reports.push(await w.tick()); w.advance(); }
  // 3 empty requests at the door (voice / command sign) — after the hour, the same commands as live
  const cmds = makeCommands(w.view(), w.ports(), new Map());
  const empty = await Promise.all(['', '  ', '\t'].map(id => cmds.sign(id)));
  return { w, reports, empty };
}

describe('JUDGE-REJECT-TO-DOOR-GUARD E4 scene — refusals move to the door', () => {
  out('run', { command: 'bun test src/judge-butler/judge-door-guard.sim.test.ts', universe: 'test (in-memory board · temp butler memory)', ticks: TICKS, tickMin: TICK_MIN, holdMin: HOLD_MS / 60_000 });

  test('door OFF (before) vs ON (after): per reason one door block · same-reason re-refusal 0 · butler refusals −80% or more', async () => {
    const before = await hour(0);
    const after = await hour(HOLD_MS);
    const count = (cs: Array<{ kind: string; subject: string; why: string }>) => {
      const by: Record<string, number> = {};
      for (const c of cs) { const reason = c.kind === 'door-block' ? c.why.split(' · ')[0]! : doorReasonOf(c.why); by[`${c.kind}:${reason}`] = (by[`${c.kind}:${reason}`] ?? 0) + 1; }
      return by;
    };
    const b = before.w.cases(); const a = after.w.cases();
    out('before', { door: 'off', refusals: b.length, byKindReason: count(b), emptyDoor: before.empty.map(e => e.line) });
    out('after', { door: 'on', refusals: a.length, byKindReason: count(a), emptyDoor: after.empty.map(e => e.line),
      doorBlocks: a.filter(c => c.kind === 'door-block').map(c => ({ cell: c.subject, reason: c.why.split(' · ')[0] })),
      heldPerTick: after.reports.map(r => r.doorHeld?.length ?? 0) });
    // Main deduplicates refusal cases, so compare actual judgments rather than persisted case counts.
    const beforeJudged = before.reports.reduce((n, r) => n + r.signRefused.length, 0);
    const afterJudged = after.reports.reduce((n, r) => n + r.signRefused.length - (r.doorHeld?.length ?? 0), 0);
    const reduction = Math.round((1 - afterJudged / beforeJudged) * 1000) / 10;
    out('kpi', { judgmentsBefore: beforeJudged, judgmentsAfter: afterJudged, reductionPct: reduction });

    expect(beforeJudged).toBe(72);
    expect(afterJudged).toBe(6);
    expect(count(b)).toEqual({ 'sign-refused:no-receipt': 3, 'sign-refused:unmet': 3 });
    expect(count(a)).toEqual({ 'door-block:no-receipt': 3, 'door-block:unmet': 3 });
    // one door block per cell · never twice for the same reason within the hold
    expect(new Set(a.map(c => c.subject)).size).toBe(6);
    expect(after.reports.map(r => r.doorHeld?.length ?? 0)).toEqual([0, ...Array(TICKS - 1).fill(6)]);
    expect(reduction).toBeGreaterThanOrEqual(80);
    // empty requests: refused at the door with their reason, no case written, both worlds
    for (const e of [...before.empty, ...after.empty]) expect(e).toEqual({ ok: false, line: '서명 거절 — 빈 요청: 칸 id 없음 (문: empty)' });
    // the board is untouched: nothing signed
    expect([...after.w.cells.values()].every(c => c.status === 'yellow')).toBe(true);
    // source: #65533 (pregate failed at 6924.62ms > bun 5000ms default under load)
  }, 60_000);

  test('a held cell asked for directly is refused at the door with its reason (voice / command door)', async () => {
    const w = world(HOLD_MS);
    for (let t = 0; t < 3; t++) { await w.tick(); w.advance(); } // 15 min in — inside the hold
    const n = w.cases().length;
    const cmds = makeCommands(w.view(), w.ports(), new Map());
    const r = await cmds.sign('NR-1');
    out('door-request', { cell: 'NR-1', line: r.line });
    expect(r.ok).toBe(false);
    expect(r.line.startsWith('NR-1 서명 거절 — 시뮬 영수 미충족')).toBe(true);
    expect(r.line.endsWith('(문: no-receipt · 영수/근거가 바뀌면 다시 판정)')).toBe(true);
    expect(w.cases().length).toBe(n); // held: no new refusal case
  });

  test('the door opens at once when the inputs change (a receipt appears) · and holds across a restart of the butler', async () => {
    const w = world(HOLD_MS);
    await w.tick(); w.advance();
    // restart: a new memory instance over the same root reads the door from state.json
    const restarted = { ...w.ports(), memory: fileMemory(w.root) };
    const r2 = await runTick(w.view(), restarted); w.advance();
    expect(r2.doorHeld?.map(x => x.cell).sort()).toEqual(['NR-1', 'NR-2', 'NR-3', 'UN-1', 'UN-2', 'UN-3']);
    // NR-1's owner produces the sim world receipt for its head → a new fingerprint → judged and signed on the next tick
    const pr = 41201; const h = w.facts.get(pr)!.landedHead!;
    w.setSummaries([...w.summaries(), ...runs(pr, h, 'pass')]);
    w.cells.set('NR-1', { ...w.cells.get('NR-1')!, evidence: `#${pr} merged\nsim world ${SM} receipt attached` });
    const r3 = await w.tick();
    out('reopen', { signed: r3.signed, held: r3.doorHeld?.map(x => x.cell), restartHeld: r2.doorHeld?.length });
    expect(r3.signed).toEqual(['NR-1']);
    expect(r3.doorHeld?.map(x => x.cell).sort()).toEqual(['NR-2', 'NR-3', 'UN-1', 'UN-2', 'UN-3']);
  });
});
