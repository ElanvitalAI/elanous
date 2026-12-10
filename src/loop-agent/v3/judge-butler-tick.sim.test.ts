// JUDGE-BUTLER-PRESIGN-TIME (review #43868) — runner scene: the REAL judge-butler tick runner (judgeButlerTickWith · the same
// runner `eln loop agent judge-butler tick` runs) ⊕ the real body (wakeButler → runTick) ⊕ the real butler memory under a temp
// root. Only the clock and the outside I/O are swapped: the board/collect (liveContext), voice mail (inboxPass), heartbeat, the
// checklist KPI read and the journal rollup. One sign costs 120 s on the tick's clock (JUDGE-TICK-COMPLETE scene, live 12-06).
//   wall    — the pre-body eats 840 s (12-07 11:33Z): signs run from the body start to the wall, no voice turn is left → no voice
//             call, the report is saved, the rest carries over; budget.phases / tickSec come from the runner's own last-tick.json
//   post    — a slow journal rollup after the report is counted in tail and tickSec (measured to the rollup's end)
//   late    — a boot past the wall: 0 signs, signWindowSec 0 (never negative), the tick still reports
// Each world prints one `JUDGE-PRESIGN {json}` line.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrCellBinding } from '../../land-graph/cell-link.js';
import type { ButlerPorts, ButlerView } from '../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../judge-butler/done-when.js';
import { butlerHome, fileMemory } from '../../judge-butler/memory.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from './kind-runners.js';

const SEC = 1000; // ms per second
const T0 = Date.parse('2026-12-07T00:00:00.000Z'); // the tick process start (any fixed instant)
const SIGN_SEC = 120; // 출처: #43323 JUDGE-TICK-COMPLETE scene — one criterion judgment under HQ load (~2 min between signs)
// 출처: #43868 agent.yaml judge-butler policies (tick_wall_budget_sec 1440 · tick_tail_reserve_sec 300 · tick_sign_min_sec 600 · brain_timeout_sec 90 · collect 120/600 s · carry 60 min)
const POLICIES = { tick_wall_budget_sec: 1440, tick_tail_reserve_sec: 300, tick_sign_min_sec: 600, brain_timeout_sec: 90, collect_budget_sec: 120, collect_hard_budget_sec: 600, collect_carry_max_min: 60 };
const out = (event: string, data: Record<string, unknown>): void => console.log(`JUDGE-PRESIGN ${JSON.stringify({ event, ...data })}`);
const head = (n: number): string => n.toString(16).padStart(2, '0').repeat(20);
const declares = (id: string): PrCellBinding => ({ declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] });

function world(o: { cells: number; preBodySec: number; rollupSec: number }) {
  const root = mkdtempSync(join(tmpdir(), 'judge-presign-'));
  const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>();
  for (let i = 1; i <= o.cells; i++) {
    const id = `PS-${i}`; const pr = 43800 + i; const h = head(i); // 출처: #43868 synthetic PR numbers for the scene
    cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head', updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
    facts.set(pr, { pr, merged: true, landedHead: h, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: declares(id),
      receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } }); // 출처: #43323 seeded green receipt
  }
  let now = T0;
  const calls = { inbox: 0, rollup: 0, collectHardSec: null as number | null };
  const ports: ButlerPorts = {
    memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => now,
    sign(id, evidence, expected, attribution) {
      const c = cells.get(id)!;
      if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
      cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
    },
    readCell: id => cells.get(id) ?? null,
    freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => { now += SIGN_SEC * SEC; return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }; },
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  } as ButlerPorts;
  const io: JudgeButlerTickIo = {
    nowMs: () => now,
    processStartMs: () => T0,
    early: () => ({ ...POLICIES }),
    compiled: () => null,
    lock: () => ({ held: false, release() {} }) as never,
    liveContext: (_d, opts) => {
      calls.collectHardSec = opts.collect?.hardBudgetSec ?? null;
      now += o.preBodySec * SEC; // collect ⊕ everything before the body
      const view: ButlerView = { now: new Date(now), version: '0.4.8', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs: null };
      return { view, ports, inbox: null, store: null, stateRoot: root, close() {} } as never;
    },
    cards: () => undefined as never,
    voiceLlm: () => null,
    phaseBegin: () => null,
    recovery: () => null,
    smart: async () => null,
    inboxPass: (async () => { calls.inbox++; return null; }) as never,
    beat: () => {},
    liveWaitCells: async () => null,
    journalRollup: async () => { calls.rollup++; now += o.rollupSec * SEC; },
    l0: () => 'OP',
  };
  const tick = async () => {
    await judgeButlerTickWith(io)({ stateRoot: root });
    return JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8')) as { signed: string[]; budget: Record<string, unknown> & { phases: Record<string, number> } };
  };
  return { root, cells, calls, tick, now: () => now };
}

describe('JUDGE-BUTLER-PRESIGN-TIME runner scene — the real tick runner over a swapped clock and I/O', () => {
  test('wall: the body signs from its start to the wall · 0 voice turns left → no voice call · phases and tickSec in last-tick.json', async () => {
    const w = world({ cells: 8, preBodySec: 840, rollupSec: 0 }); // 출처: #43868 12-07 11:33Z ~14 min before the body · 8 cells (> the room)
    const r = await w.tick();
    out('wall', { signed: r.signed, budget: r.budget, inboxCalls: w.calls.inbox });
    // body start 840 s → deadline 840 + 600 = 1440 = the wall: signs start at 840 · 960 · 1080 · 1200 · 1320 (120 s each)
    expect(r.signed).toEqual(['PS-1', 'PS-2', 'PS-3', 'PS-4', 'PS-5']);
    expect(r.budget.deferredSigns).toBe(3); // 출처: #43868 8 cells − 5 signed
    expect(r.budget.signWindowSec).toBe(600); // 출처: #43868 tick_sign_min_sec 600 from the body start
    expect(w.calls.inbox).toBe(0); // the body ended at the wall: no voice LLM turn is started
    expect(r.budget.inboxSkipped).toBe('no-wall-room');
    expect(r.budget.phases.collect).toBe(840); // 출처: #43868 the pre-body time injected by the collect boundary
    expect(r.budget.phases.body).toBe(600); // 출처: #43868 5 signs × 120 s
    expect(r.budget.phases['port.judgeCriterion']).toBe(600); // 출처: #43868 the body's inner phase: 5 judgments × 120 s
    expect(r.budget.tickSec).toBe(1440); // 출처: #43323 agent.yaml tick_wall_budget_sec 1440 — the tick ends at the wall, not past it
    expect(r.budget.measuredTo).toBe('journal-rollup');
    expect(fileMemory(w.root).readState().signCarry).toEqual(['PS-6', 'PS-7', 'PS-8']); // carried to the next tick
  });

  test('post: a slow journal rollup after the report is counted in tail and tickSec', async () => {
    const w = world({ cells: 1, preBodySec: 60, rollupSec: 45 }); // 출처: #43868 one cell · 60 s pre-body · 45 s injected rollup delay
    const r = await w.tick();
    out('post', { budget: r.budget, rollups: w.calls.rollup });
    expect(w.calls.rollup).toBe(1);
    expect(r.budget.phases.tail).toBe(45); // 출처: #43868 the injected post-processing delay
    expect(r.budget.tickSec).toBe(60 + 120 + 45); // 출처: #43868 pre-body 60 · one sign 120 · rollup 45
    expect(r.budget.tickSec).toBe(Math.round((w.now() - T0) / SEC)); // measured to the real end point
  });

  test('late: a boot past the wall — 0 signs, signWindowSec 0 (never negative), the tick still reports', async () => {
    const w = world({ cells: 3, preBodySec: 1500, rollupSec: 0 }); // 출처: #43868 body start 1500 s > the 1440 s wall
    const r = await w.tick();
    out('late', { signed: r.signed, budget: r.budget });
    expect(r.signed).toEqual([]);
    expect(r.budget.deferredSigns).toBe(3); // 출처: #43868 all 3 cells carried
    expect(r.budget.signWindowSec).toBe(0);
    expect(w.calls.inbox).toBe(0);
    expect([...w.cells.values()].every(c => c.status === 'yellow')).toBe(true);
  });

  test('collect hard budget is shrunk by the runner so the body keeps its sign share', async () => {
    const w = world({ cells: 1, preBodySec: 0, rollupSec: 0 });
    await w.tick();
    expect(w.calls.collectHardSec).toBe(1440 - 300 - 600 - 90); // 출처: #43868 wall − tail − sign share − one brain turn (boot 0)
  });
});
