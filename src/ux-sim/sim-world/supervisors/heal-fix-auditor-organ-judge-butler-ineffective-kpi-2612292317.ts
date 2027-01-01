import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario } from '../types.js';

// This scene proves only the single-failure concurrency slice; it does not replay
// the 628-to-628 event or establish a time-limited hold.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-JUDGE-BUTLER-INEFFECTIVE-KPI-2612292317',
  title: 'One unavailable judgment does not serialize unrelated work',
  async run(ctx) {
    const cells = new Map<string, CellIn>();
    const facts = new Map<number, PrFacts>();
    for (let i = 1; i <= 8; i++) {
      const id = `PAR-${i}`, pr = 43000 + i, head = i.toString(16).padStart(40, '0');
      cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head' });
      facts.set(pr, { pr, merged: true, landedHead: head, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } });
    }
    let active = 0, started = 0;
    const starts: number[] = [];
    const memory = fileMemory(join(ctx.universeRoot, 'judge'));
    const ports: ButlerPorts = {
      memory, merged: new Set(facts.keys()), readCell: id => cells.get(id) ?? null,
      freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
      sign(id, evidence, expected, attribution) {
        const c = cells.get(id)!;
        if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
        cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
      },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => {
        const index = started++; starts.push(++active);
        await new Promise(resolve => setTimeout(resolve, index === 0 ? 30 : 5));
        active--;
        if (index === 0) throw new Error('judge unavailable');
        return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'fixture' })) };
      },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const view: ButlerView = { now: new Date('2026-12-29T22:52:26.506Z'), version: '0.4.33', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] };
    const result = await runTick(view, ports);
    const observed = { starts, signed: result.signed, degraded: memory.cases().filter(c => c.kind === 'sign-degraded').length, firstReason: memory.cases().find(c => c.kind === 'sign' && c.subject === 'PAR-1')?.why ?? '' };
    ctx.recorder.event('single-judgment-failure', observed);
    const ok = JSON.stringify(starts) === JSON.stringify([1, 2, 3, 4, 1, 2, 3, 4]) &&
      JSON.stringify(result.signed) === JSON.stringify(['PAR-1', 'PAR-2', 'PAR-3', 'PAR-4', 'PAR-5', 'PAR-6', 'PAR-7', 'PAR-8']) &&
      observed.degraded === 0 && observed.firstReason.includes('judge');
    return ok ? { ok: true } : { ok: false, reason: 'single-failure-serialized', diff: JSON.stringify(observed) };
  },
}];
