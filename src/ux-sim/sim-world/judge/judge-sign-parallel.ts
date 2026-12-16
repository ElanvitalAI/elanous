import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-SIGN-PARALLEL',
  title: 'Parallel judge assessments sign in order and degrade safely',
  async run(ctx) {
    async function exercise(mode: 'normal' | 'outage' | 'stale') {
      const cells = new Map<string, CellIn>();
      const facts = new Map<number, PrFacts>();
      for (let i = 1; i <= 8; i++) {
        const id = `PAR-${i}`, pr = 43000 + i, head = i.toString(16).padStart(40, '0');
        cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head' });
        facts.set(pr, { pr, merged: true, landedHead: head, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } });
      }
      let active = 0, max = 0, started = 0;
      let releaseFirstWave!: () => void;
      const firstWave = new Promise<void>(resolve => { releaseFirstWave = resolve; });
      const activeAtStart: number[] = [], writes: string[] = [], supervisors: string[] = [];
      const memory = fileMemory(join(ctx.universeRoot, mode));
      // Exercises the real runTick, but sign writes to this in-memory fixture;
      // it does not verify the production checklist persistence port.
      const ports: ButlerPorts = {
        memory, merged: new Set(facts.keys()), readCell: id => cells.get(id) ?? null,
        freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
        sign(id, evidence, expected, attribution) {
          const cell = cells.get(id)!;
          if (cell.status !== expected.status) throw new Error(`stale cell ${id}`);
          writes.push(id); supervisors.push(attribution.supervisedBy);
          cells.set(id, { ...cell, status: 'green', evidence, updatedBy: attribution.decidedBy });
        },
        decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
        judgeCriterion: async input => {
          const index = started++; activeAtStart.push(++active); max = Math.max(max, active);
          if (mode === 'stale' && index === 1) {
            const fact = facts.get(43001)!;
            facts.set(43001, { ...fact, receipt: { ...fact.receipt!, head: 'f'.repeat(40) } });
          }
          if (index === 3) releaseFirstWave();
          if (index < 4) await firstWave;
          active--;
          if (mode === 'outage') throw new Error('judge unavailable');
          return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'fixture' })) };
        },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      };
      const view: ButlerView = { now: new Date('2026-12-14T00:00:00Z'), version: '0.4.7', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] };
      const result = await runTick(view, ports);
      return { writes, supervisors, max, activeAtStart, signed: result.signed, refused: result.signRefused.map(row => row.cell), state: Object.keys(memory.readState().signed), cases: memory.cases().filter(c => c.kind === 'sign').map(c => c.subject), degraded: memory.cases().filter(c => c.kind === 'sign-degraded').map(c => c.subject) };
    }
    const normal = await exercise('normal'), outage = await exercise('outage'), stale = await exercise('stale');
    const ids = Array.from({ length: 8 }, (_, i) => `PAR-${i + 1}`);
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const ok = normal.max === 4 && same(normal.writes, ids) && same(normal.signed, ids) && same(normal.state, ids) && same(normal.cases, ids)
      && outage.max === 4 && same(outage.activeAtStart, [1, 2, 3, 4, 1, 1, 1, 1]) && same(outage.writes, ids)
      && same(outage.supervisors, ids.map(() => 'JUD')) && same(outage.degraded, ['PAR-1'])
      && stale.max === 4 && same(stale.refused, ['PAR-1']) && same(stale.writes, ids.slice(1));
    ctx.recorder.event('judge.sign-parallel', { normal, outage, stale });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ normal, outage, stale }) };
  },
}];
