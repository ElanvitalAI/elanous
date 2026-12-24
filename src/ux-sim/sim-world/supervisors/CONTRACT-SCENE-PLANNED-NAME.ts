import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { bindPlannedScenes } from '../../../kit/requirement-judge/contract-evidence.js';
import { loadSimEvidencePolicy, simWorldScenes, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenario } from '../types.js';

// A scene that is really registered: the contract below plans it in another world and under another name.
const WORLD = 'ops' as const, SCENE = 'SPOT-USERNS-JOB-MIRROR-ACCESS-FAIL', PLANNED = `supervisors/GOAL-${SCENE}-PROOF`;
const EXERCISED = 'src/cli/release-checklist-read-cli.ts';
type Case = { status?: 'new' | 'exists'; passed?: boolean; files?: string[]; ref?: string; registry?: 'two' | 'none' };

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
      const sceneWorlds = (world: string) => {
        const scenes = simWorldScenes(world);
        if (c.registry === 'two' && world === WORLD) return new Set([...(scenes ?? []), `GOAL-${SCENE}`]);
        if (c.registry === 'none' && world === WORLD) return new Set([...(scenes ?? [])].filter(scene => scene !== SCENE));
        return scenes;
      };
      const before = structuredClone(parsed.value); // its own copy: a change in place must show
      const bound = bindPlannedScenes(parsed.value, id, sceneWorlds);
      const keptByBinding = isDeepStrictEqual(parsed.value, before);
      let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM-H', contract: parsed.value, evidence: `pull/${pr} merged` };
      const ports: ButlerPorts = { sceneWorlds, memory: fileMemory(join(ctx.universeRoot, name)), merged: new Set([pr]), readCell: () => cell, freshFacts: () => facts, simSummaries: () => [summary],
        simSourceAt: (_head, path) => readFileSync(join(root, path), 'utf8'),
        sign: (_id, evidence) => { cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' } as CellIn; },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
      const tick = await runTick({ now: new Date(), version: null, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
      const why = [...tick.signRefused, ...tick.notSigned].map(r => r.why).join(' | ');
      ctx.recorder.event('planned-scene', { name, status: cell.status, why, boundScene: bound.core[0]!.proof.ref });
      return { signed: cell.status === 'green', kept: keptByBinding && isDeepStrictEqual(cell.contract, before), why, coreRef: bound.core[0]!.proof.ref, edgeRef: bound.edges[0]!.proof.ref, universeRef: bound.universe![0]!.proof.ref };
    };
    const cases: Array<{ name: string; input: Case; signed: boolean; ref: string }> = [
      { name: 'one registered scene', input: {}, signed: true, ref: `${WORLD}/${SCENE}` },
      { name: 'red receipt', input: { passed: false }, signed: false, ref: `${WORLD}/${SCENE}` },
      { name: 'another cell PR', input: { files: ['src/unrelated.ts'] }, signed: false, ref: `${WORLD}/${SCENE}` },
      { name: 'two registered scenes', input: { registry: 'two' }, signed: false, ref: PLANNED },
      { name: 'no registered scene', input: { registry: 'none' }, signed: false, ref: PLANNED },
      { name: 'existing planned name', input: { status: 'exists' }, signed: false, ref: PLANNED },
      { name: 'different stem', input: { ref: 'supervisors/GOAL-NOT-SHIPPED-ANYWHERE-PROOF' }, signed: false, ref: 'supervisors/GOAL-NOT-SHIPPED-ANYWHERE-PROOF' },
    ];
    for (const test of cases) {
      const seen = await judge(test.name, test.input);
      if (seen.signed !== test.signed) return { ok: false, reason: 'planned scene tick', diff: `${test.name}: expected tick signed=${test.signed}, observed signed=${seen.signed}.\n${seen.why}` };
      if (seen.coreRef !== test.ref || seen.edgeRef !== test.ref) return { ok: false, reason: 'planned scene binding', diff: `${test.name}: expected C1 and E1 scene ${test.ref}, observed C1 ${seen.coreRef} and E1 ${seen.edgeRef}.` };
      const expectedUniverse = `eln sim run ${test.ref} --cell ${id}`;
      if (seen.universeRef !== expectedUniverse) return { ok: false, reason: 'planned universe', diff: `${test.name}: expected U1 command ${expectedUniverse}, observed ${seen.universeRef}.` };
      if (!seen.kept) return { ok: false, reason: 'stored contract', diff: `${test.name}: expected stored contract unchanged, observed it changed.` };
      if (!seen.signed && !seen.why) return { ok: false, reason: 'refusal reason', diff: `${test.name}: expected a refusal explanation, observed none.` };
      if (test.name === 'different stem' && !seen.why.includes('GOAL-NOT-SHIPPED-ANYWHERE-PROOF')) return { ok: false, reason: 'refusal names the scene', diff: `${test.name}: expected the refusal to name GOAL-NOT-SHIPPED-ANYWHERE-PROOF, observed: ${seen.why}` };
    }
    return { ok: true };
  },
}];
