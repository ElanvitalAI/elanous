// JUDGE-TICK-COMPLETE — E4 synthetic scene (test universe · in-memory board · the real butler memory under a temp root · the SAME
// runTick as live). Live 12-06 07:40Z → 12-07 03:00Z: 19 ticks in a row were killed at the 1800 s sub-thread cap mid sign pass
// (~2 min per sign under HQ load) → no report, no state, no beat for 15 h. Here one sign costs 120 s on the tick's clock:
//   no deadline (before) — the pass runs every sign (8 × 120 s = 16 min, past a 10-min room)
//   deadline (after)     — signs stop at the deadline, the tick still reports · the deferred cells run first next tick
//   edge                 — a deadline already past: 0 signs, the tick still completes (state · lastTickAt written)
// Each world prints one `JUDGE-TICK {json}` line. No shadow mode.
//
// run: bun test src/judge-butler/judge-tick-complete.sim.test.ts
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrCellBinding } from '../land-graph/cell-link.js';
import { runTick, type ButlerPorts, type ButlerView } from './body.js';
import type { CellIn, PrFacts } from './done-when.js';
import { fileMemory } from './memory.js';

const out = (event: string, data: Record<string, unknown>): void => console.log(`JUDGE-TICK ${JSON.stringify({ event, ...data })}`);
const T0 = Date.parse('2026-12-07T00:00:00.000Z');
const SIGN_MS = 120_000; // one criterion judgment under HQ load (live 12-06: ~2 min between signs)
const head = (n: number): string => n.toString(16).padStart(2, '0').repeat(20);
const declares = (id: string): PrCellBinding => ({ declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] });

function world(n: number) {
  const root = mkdtempSync(join(tmpdir(), 'judge-tick-complete-'));
  const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>();
  for (let i = 1; i <= n; i++) {
    const id = `TC-${i}`; const pr = 43300 + i; const h = head(i);
    cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head', updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
    facts.set(pr, { pr, merged: true, landedHead: h, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: declares(id),
      receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } });
  }
  let clock = T0;
  const memory = fileMemory(root);
  const ports: ButlerPorts = {
    memory, merged: new Set(facts.keys()), clockMs: () => clock,
    sign(id, evidence, expected, attribution) {
      const c = cells.get(id)!;
      if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
      cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
    },
    readCell: id => cells.get(id) ?? null,
    freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => { clock += SIGN_MS; return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }; },
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  };
  const view = (signDeadlineMs: number | null): ButlerView => ({ now: new Date(clock), version: '0.4.7', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs });
  return { cells, memory, ports, view, clock: () => clock, tick: (room: number | null) => runTick(view(room === null ? null : clock + room), ports, { measureWaits: true }) };
}

describe('JUDGE-TICK-COMPLETE E4 scene — the sign pass ends at the deadline and the tick reports', () => {
  test('before (no deadline) vs after (10-min room): signs stop at the deadline · deferred cells run first next tick', async () => {
    const before = world(8);
    const b = await before.tick(null);
    out('before', { signed: b.signed.length, usedMin: (before.clock() - T0) / 60_000, deferred: b.budget?.deferredSigns });
    expect(b.signed.length).toBe(8);
    expect(b.waits?.criterion?.count).toBe(8);
    expect(b.waits?.criterion?.seconds).toBeGreaterThanOrEqual(960); // concurrent waits overlap
    expect(b.waits?.confirmation?.count).toBe(8);
    expect(b.waits?.shards?.count).toBe(1);
    expect(before.clock() - T0).toBe(8 * SIGN_MS); // 16 min — past a 10-min room (live: past the 30-min cap)

    const after = world(8);
    const a1 = await after.tick(5 * SIGN_MS);
    const st1 = after.memory.readState();
    out('after-1', { signed: a1.signed, deferred: a1.budget?.deferredSigns, carry: st1.signCarry, usedMin: (after.clock() - T0) / 60_000 });
    expect(a1.signed).toEqual(['TC-1', 'TC-2', 'TC-3', 'TC-4', 'TC-5']);
    expect(a1.budget?.deferredSigns).toBe(3);
    expect(st1.signCarry).toEqual(['TC-6', 'TC-7', 'TC-8']);
    expect(st1.lastTickAt).toBe(new Date(T0).toISOString()); // the tick completed: state written
    expect(a1.notSigned.filter(x => x.why === '틱 서명 예산 소진 — 다음 틱').map(x => x.cell)).toEqual(['TC-6', 'TC-7', 'TC-8']);

    const a2 = await after.tick(5 * SIGN_MS);
    out('after-2', { signed: a2.signed, deferred: a2.budget?.deferredSigns, carry: after.memory.readState().signCarry });
    expect(a2.signed).toEqual(['TC-6', 'TC-7', 'TC-8']);
    expect(a2.budget?.deferredSigns).toBe(0);
    expect(after.memory.readState().signCarry).toEqual([]);
    expect([...after.cells.values()].every(c => c.status === 'green')).toBe(true);
  });

  test('edge: a deadline already past — 0 signs, the tick still completes · the carried cells go first', async () => {
    const w = world(4);
    const r = await w.tick(-1);
    const st = w.memory.readState();
    out('edge-past', { signed: r.signed.length, deferred: r.budget?.deferredSigns, carry: st.signCarry, lastTickAt: st.lastTickAt });
    expect(r.signed).toEqual([]);
    expect(r.budget?.deferredSigns).toBe(4);
    expect(st.lastTickAt).not.toBeNull();
    expect(st.signCarry).toEqual(['TC-1', 'TC-2', 'TC-3', 'TC-4']);
    // carry order wins over plan order: only TC-3 carried → TC-3 signs first with room for one sign
    w.memory.writeState({ ...w.memory.readState(), signCarry: ['TC-3'] });
    const r2 = await w.tick(1);
    out('edge-carry-first', { signed: r2.signed });
    expect(r2.signed).toEqual(['TC-3']);
  });
});
