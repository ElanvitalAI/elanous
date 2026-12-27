import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLedgerSshGrep } from '../../../land-graph/receipt-evidence.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario } from '../types.js';

const READY_CELLS = 12; // not-policy: contract universe U1
const PREP_MS = 2_000; // not-policy: one synthetic slow sign-road read in the scene
const AI_MS = 1_000; // not-policy: one synthetic criterion answer in the scene
const SIGN_WINDOW_MS = 20_000; // not-policy: scene room used to distinguish prepared from serial reads
const CUT_WINDOW_MS = 2_500; // not-policy: scene deadline that carries the remaining cells
const PR_BASE = 47_000; // not-policy: isolated synthetic PR namespace
const head = (n: number): string => n.toString(16).padStart(2, '0').repeat(20);
const cell = (id: string, pr: number): CellIn => ({ id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head' });
const fact = (pr: number, id: string): PrFacts => ({ pr, merged: true, landedHead: head(pr), files: [`src/${id}.ts`], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head: head(pr), dir: `PREGATE-GREEN/${pr}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-ROUND-KEEPS-MOVING', title: 'Slow sign-road reads do not stop a judge round',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'judge-round-moving-'));
    try {
      const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>(); let clock = 0; const cached = new Set<string>();
      for (let i = 1; i <= READY_CELLS; i++) { const id = `MOVE-${i}`, pr = PR_BASE + i; cells.set(id, cell(id, pr)); facts.set(pr, fact(pr, id)); }
      const ports: ButlerPorts = {
        memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => clock,
        readCell: id => cells.get(id) ?? null,
        freshFacts: c => new Map([...facts].filter(([pr]) => c.evidence?.includes(`#${pr}`))),
        prepareSignRoad: (round, all) => { clock += PREP_MS; for (const c of round) for (const pr of [...all.keys()]) if (c.evidence?.includes(`#${pr}`)) cached.add(`${c.id}:${pr}`); },
        goalFloorInput: (id, f) => { if (!cached.has(`${id}:${f.pr}`)) clock += PREP_MS; return null; },
        decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
        judgeCriterion: async input => { clock += AI_MS; return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }; },
        sign(id, evidence, expected, attribution) { const c = cells.get(id)!; if (c.status !== expected.status) throw new Error('snapshot moved'); cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy }); },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      };
      const view: ButlerView = { now: new Date(0), version: 'sim', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs: SIGN_WINDOW_MS };
      const moved = await runTick(view, ports, { measureWaits: true });
      if (moved.signed.length < 11 || moved.signRound?.carried !== 0) return { ok: false, diff: `slow sign road signed ${moved.signed.length}/12; ${JSON.stringify(moved.signRound)}` };
      for (const [id, c] of cells) cells.set(id, { ...c, status: 'yellow' });
      cached.clear(); clock = 0;
      const regressed = await runTick({ ...view, cells: [...cells.values()], signDeadlineMs: SIGN_WINDOW_MS }, { ...ports, memory: fileMemory(join(root, 'regressed')), prepareSignRoad: undefined });
      if (regressed.signed.length >= 11) return { ok: false, diff: `removing prepareSignRoad stayed green (${regressed.signed.length}/12)` };

      const carryCells = [...cells.values()].map((c, i) => ({ ...c, id: `CARRY-${i + 1}`, status: 'yellow' as const }));
      const carryFacts = new Map([...facts].map(([pr, f], i) => [pr, { ...f, binding: { ...f.binding!, declared: [`CARRY-${i + 1}`] } }] as const));
      const carryPorts: ButlerPorts = { ...ports, memory: fileMemory(join(root, 'carry')), merged: new Set(carryFacts.keys()), readCell: id => carryCells.find(c => c.id === id) ?? null, freshFacts: c => new Map([...carryFacts].filter(([pr]) => c.evidence?.includes(`#${pr}`))), goalFloorInput: () => null, prepareSignRoad: undefined,
        judgeCriterion: async input => { clock += AI_MS; return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }; },
        sign(id, evidence, expected, attribution) { const c = carryCells.find(c => c.id === id)!; if (c.status !== expected.status) throw new Error('snapshot moved'); Object.assign(c, { status: 'green', evidence, updatedBy: attribution.decidedBy }); },
      };
      clock = 0; const cut = await runTick({ ...view, cells: carryCells, prFacts: carryFacts, signDeadlineMs: CUT_WINDOW_MS }, carryPorts, { measureWaits: true });
      if (cut.signed.length < 1 || cut.signRound?.carried !== READY_CELLS - cut.signed.length) return { ok: false, diff: `deadline cut signed ${cut.signed.length}, carried ${cut.signRound?.carried}` };

      let asked = 0; const grep = createLedgerSshGrep(() => { asked++; return { status: 255, stdout: '' }; }, host => host === 'retired' ? 'host-unavailable retired (registry retired)' : null);
      const retired = grep('retired', '/tmp/raw'); const unknown = grep('seat-host', '/tmp/raw');
      if (!retired.skipped || asked !== 1 || unknown.skipped) return { ok: false, diff: `host routing retired=${JSON.stringify(retired)} unknown=${JSON.stringify(unknown)} asked=${asked}` };
      ctx.recorder.event('judge.round-keeps-moving', { signed: moved.signed.length, carried: cut.signRound?.carried ?? 0, refused: moved.signRefused.length, waits: moved.waits });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
