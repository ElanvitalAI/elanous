// The round after a cut one has a short time to sign. Planning alone takes longer than that, so the time must start when planning has ended.
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { SimWorldScenario } from '../types.js';

const second = 1_000;
const start = Date.parse('2026-12-27T00:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-SIGN-TIME-STARTS-AFTER-PLANNING',
  title: 'The time for signing starts when planning has ended, also in the round after a cut one',
  async run(ctx) {
    async function round(name: string, roomSec: number, recovery: boolean) {
      const cells = new Map<string, CellIn>(), facts = new Map<number, PrFacts>();
      for (let i = 1; i <= 8; i++) {
        const id = `TIME-${i}`, pr = 43000 + i, head = i.toString(16).padStart(40, '0');
        cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head' });
        facts.set(pr, { pr, merged: true, landedHead: head, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
          receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } });
      }
      let clock = start, planned = false, planEnd = start, lastSign = start;
      const memory = fileMemory(join(ctx.universeRoot, name));
      const ports: ButlerPorts = {
        memory, merged: new Set(facts.keys()), readCell: id => cells.get(id) ?? null, clockMs: () => clock,
        // Planning reads the past scene runs once: 285 synthetic seconds.
        simSummaries: () => { if (!planned) { planned = true; clock += 285 * second; planEnd = clock; } return []; },
        prSimSummaries: () => [],
        freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
        sign(id, evidence, _expected, attribution) { lastSign = clock; cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: attribution.decidedBy }); },
        decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
        judgeCriterion: async input => { clock += 30 * second; return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'ok' })) }; },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      };
      const latestMs = start + roomSec * second;
      // The recovery time of the round (120 s) counted from the start of the body, as the runner hands it over.
      const view: ButlerView = { now: new Date(start), version: '0.4.7', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [],
        signDeadlineMs: Math.min(latestMs, start + 120 * second), workDeadlineMs: latestMs + 45 * second, reportDeadlineMs: latestMs + 105 * second,
        ...(recovery ? { signRecovery: { windowMs: 120 * second, latestMs } } : {}) };
      const result = await runTick(view, ports);
      return { planned, signed: result.signed.length, deferred: result.budget?.deferredSigns ?? 0, left: result.budget?.signLeftSec ?? null, signedForSec: (lastSign - planEnd) / second, pastLatest: lastSign > latestMs + 30 * second };
    }
    const whole = await round('whole', 900, true);   // C1: the whole 120 s after planning
    const short = await round('short', 345, true);   // E1: the wall comes first, the report keeps its room
    const none = await round('none', 200, true);     // E2: planning went past the latest moment, nothing new starts
    const ok = whole.planned && whole.left === 120 && whole.signed >= 4 && whole.signed < 8 && whole.deferred === 8 - whole.signed
      && short.left === 60 && short.signed >= 1 && short.signed < whole.signed && !short.pastLatest
      && none.left === 0 && none.signed === 0 && none.deferred === 8;
    ctx.recorder.event('judge.sign-time-after-planning', { whole, short, none });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ whole, short, none }) };
  },
}];
