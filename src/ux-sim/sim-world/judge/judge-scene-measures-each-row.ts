// A receipt proves a run passed; it does not prove each row naming that run was measured.
import { join } from 'node:path';
import { contractEvidence } from '../../../kit/requirement-judge/contract-evidence.js';
import { settledFromContract, settlementGaps, type GoalContract } from '../../../kit/goal-contract/index.js';
import { reviewSceneRows } from '../../../kit/requirement-judge/scene-row-review.js';
import type { BoardJudgmentInput, SplitJudgment } from '../../../kit/requirement-judge/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-SCENE-MEASURES-EACH-ROW', title: 'A shared passing scene does not automatically prove every contract row',
  async run(ctx) {
    const proof = { kind: 'sim', ref: 'judge/JUDGE-READS-EDGE-RULING', status: 'exists' } as const;
    const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' },
      core: [{ id: 'C1', claim: 'The reviewer records a ruling.', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'A ruling is ignored.', expect: 'fixed', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'The ruling is read.', proof }] };
    const evidence = contractEvidence(contract, { sim: { need: 'met', note: 'pass', rows: [{ id: 'SIM-JUDGE-READS-EDGE-RULING', text: JSON.stringify({ world: 'judge', scene: 'JUDGE-READS-EDGE-RULING' }) }] }, focusedTests: [], reviewCoreClear: true, securityClear: true });
    const result = settledFromContract(contract, evidence);
    const edge = settlementGaps(contract, evidence, 'edges');
    ctx.recorder.event('row-measurement', { missing: result.missing, edge });
    if (!result.missing.includes('core') || !result.missing.includes('edges') || !result.missing.includes('universe')) return { ok: false, diff: `unreviewed rows passed: ${JSON.stringify(result.missing)}` };
    if (JSON.stringify(edge) !== JSON.stringify(['E1 sim judge/JUDGE-READS-EDGE-RULING'])) return { ok: false, diff: `edge row missing from refusal: ${JSON.stringify(edge)}` };
    let source = 'if (ruling.read === true) throw new Error("recorded");', calls = 0;
    const cache: Record<string, string> = {}, cacheRoot = join(ctx.universeRoot, 'row-reviews');
    const judge = async (input: BoardJudgmentInput): Promise<SplitJudgment> => {
      calls++;
      const row = input.requirements[0]!;
      return { trusted: true, policyVersion: '1', requirements: [{ id: row.id, classification: 'must', fulfilled: row.id === 'C1', evidenceIds: ['SCENE'], reason: row.id === 'C1' ? source : 'not measured' }] };
    };
    const ask = (c = contract, memory = cache) => reviewSceneRows(c, evidence, [{ pr: 1, head: 'a'.repeat(40) }], () => source, judge, memory, 'CELL', undefined, cacheRoot);
    const [first, twice] = await Promise.all([ask(), ask(contract, {})]);
    await ask(contract, {}); // A new process can recover the completed answers from disk.
    if (JSON.stringify([...first]) !== '["C1"]' || JSON.stringify([...twice]) !== '["C1"]' || calls !== 3) return { ok: false, diff: `row review and cache: ${[...first]} / ${calls}` };
    const checked = settledFromContract(contract, { ...evidence, passedSceneRows: first });
    if (JSON.stringify(checked.missing) !== '["edges","universe"]') return { ok: false, diff: `unmeasured rows counted: ${JSON.stringify(checked.missing)}` };
    source += '\nif (changed) throw new Error("changed");';
    await ask();
    if (Number(calls) !== 6) return { ok: false, diff: `changed source not reviewed again: ${calls}` };
    return { ok: true };
  },
}];
