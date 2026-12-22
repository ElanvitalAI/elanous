import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { loadSimEvidencePolicy, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenario } from '../types.js';

// A scene that is really registered: the contract below plans it in another world and under another name.
const WORLD = 'ops' as const, SCENE = 'SPOT-USERNS-JOB-MIRROR-ACCESS-FAIL', PLANNED = `supervisors/GOAL-${SCENE}-PROOF`;
const EXERCISED = 'src/cli/release-checklist-read-cli.ts';
type Case = { status?: 'new' | 'exists'; passed?: boolean; files?: string[]; ref?: string };

/** 출처: 12-22 — 333 landed cells were refused «계약 장면 미등록» while the scene their PR shipped was on main: the drafter had planned
 *  `supervisors/<cell>`, the PR had written `GOAL-<cell>-PROOF` or put it in its own world. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONTRACT-SCENE-PLANNED-NAME', title: 'The judge reads a planned scene name as the one scene that shipped, and still needs its receipt',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..'), id = SCENE, head = 'a'.repeat(40), policy = loadSimEvidencePolicy();
    const judge = async (name: string, c: Case) => {
      const pr = ctx.seed + 1, ref = c.ref ?? PLANNED, status = c.status ?? 'new';
      const proof = { kind: 'sim', ref, status } as const;
      const parsed = parseGoalContract({ contract: 'goal-contract@1', goal: id, sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: 'The change holds', security4: 'none', proof }], edges: [{ id: 'E1', case: 'The edge holds', expect: 'pinned', proof }],
        universe: [{ id: 'U1', universe: 'test', event: 'Synthetic event', proof: { kind: 'synthetic', ref: `eln sim run ${ref} --cell ${id}`, status: 'exists' } }] });
      if ('error' in parsed) throw new Error(parsed.error);
      const files = c.files ?? [EXERCISED];
      const facts = new Map<number, PrFacts>([[pr, { pr, merged: true, landedHead: head, files, securityFindings: [], reviewCoreClear: true, securityClear: true,
        scenes: [SCENE], diffScenes: [SCENE],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: ['change.test.ts'], grade: 'L2' } }]]);
      const summary: SimSummaryIn = { runId: policy.runIdBinding.replace('{pr}', String(pr)).replace('{head12}', head.slice(0, 12)),
        summary: { scenarios: Array.from({ length: policy.minSeeds }, (_, i) => policy.engines.map(engine => ({ world: WORLD, scenario: SCENE, engine: engine as 'legacy' | 'graph', seed: i + 1,
          expected: 'green' as const, actual: c.passed === false ? 'fail' as const : 'pass' as const, verdict: c.passed === false ? 'regression' as const : 'pass' as const, diffFirstLine: null, observedReason: null, dir: '', wallMs: 0 }))).flat() } };
      let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM-H', contract: parsed.value, evidence: `pull/${pr} merged` };
      const ports: ButlerPorts = { memory: fileMemory(join(ctx.universeRoot, name)), merged: new Set([pr]), readCell: () => cell, freshFacts: () => facts, simSummaries: () => [summary],
        simSourceAt: (_head, path) => readFileSync(join(root, path), 'utf8'),
        sign: (_id, evidence) => { cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' } as CellIn; },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
      const tick = await runTick({ now: new Date(), version: null, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
      const why = [...tick.signRefused, ...tick.notSigned].map(r => r.why).join(' | ');
      ctx.recorder.event('planned-scene', { name, status: cell.status, why });
      return { signed: cell.status === 'green', kept: isDeepStrictEqual(cell.contract, parsed.value), why };
    };
    const shipped = await judge('shipped', {}), red = await judge('red', { passed: false }), written = await judge('written', { status: 'exists' });
    const elsewhere = await judge('elsewhere', { files: ['src/unrelated.ts'] }), other = await judge('other', { ref: 'supervisors/GOAL-NOT-SHIPPED-ANYWHERE-PROOF' });
    const observed = { shipped: shipped.signed, contractKept: shipped.kept, red: red.signed, written: written.signed, elsewhere: elsewhere.signed, other: other.signed, otherNamed: other.why.includes('GOAL-NOT-SHIPPED-ANYWHERE-PROOF') };
    const expected = { shipped: true, contractKept: true, red: false, written: false, elsewhere: false, other: false, otherNamed: true };
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'planned scene name', diff: `${JSON.stringify(observed)} · ${shipped.why}` };
  },
}];
