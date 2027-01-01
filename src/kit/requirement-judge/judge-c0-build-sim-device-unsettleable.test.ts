import { beforeAll, expect, test } from 'bun:test';
import { parseGoalContract, type GoalContract } from '../goal-contract/index.js';
import { assessContractScenes, contractEvidence, contractUnregisteredScenes } from './contract-evidence.js';
import { loadSimEvidencePolicy, simSceneIndex, type SimSummaryIn } from './sim-evidence.js';

beforeAll(() => { simSceneIndex(); }, 60_000);

function contractFor(device: string): GoalContract {
  const result = parseGoalContract({
    contract: 'goal-contract@1', sim: { device, status: 'new' },
    core: [{ id: 'C1', claim: 'Verify the change', security4: 'none',
      proof: { kind: 'test', ref: 'change.test.ts', status: 'exists' } }],
  });
  if ('error' in result) throw new Error(result.error);
  return result.value;
}

test('every world with BUILD-SIM-DEVICE resolves its own ordinary proof reference', () => {
  for (const world of ['desktop', 'op', 'ops', 'supervisors']) {
    const contract = contractFor(world);
    const ordinary = { ...contract, core: [{ ...contract.core[0]!, id: 'C1' }] };
    expect(contractUnregisteredScenes(ordinary)).toEqual([]);
  }
});

test('a registered device settles C0 without a build-scene receipt or a scene importing the PR', () => {
  for (const world of ['ops', 'graph']) {
    const contract = contractFor(world);
    expect(contractUnregisteredScenes(contract)).toEqual([]);
    const evidence = contractEvidence(contract, { sim: { need: 'none' }, focusedTests: [] });
    expect(evidence).toMatchObject({ passedCoreRows: new Set(['C0']) });
    expect(evidence.passedProofs.size).toBe(0);
    const edge = { id: 'E1', case: 'Reuses the build proof', expect: 'pinned' as const, proof: contract.core[0]!.proof };
    const shared = { ...contract, edges: [edge] };
    expect(contractEvidence(shared, { sim: { need: 'none' }, focusedTests: [] }).passedProofs.size).toBe(0);
  }
});


test('a receipt for a duplicate scene only counts in the world that ran it', () => {
  const contract = contractFor('ops');
  const build = contract.core[0]!;
  const ordinary = { ...contract, core: [
    { ...build, id: 'C1' },
    { ...build, id: 'C2', proof: { ...build.proof, ref: 'desktop/BUILD-SIM-DEVICE' } },
  ] };
  const pr = 1;
  const head = 'a'.repeat(40);
  const policy = loadSimEvidencePolicy();
  const runId = policy.runIdBinding.replace('{pr}', String(pr)).replace('{head12}', head.slice(0, 12));
  const scenarios: SimSummaryIn['summary']['scenarios'] = Array.from({ length: policy.minSeeds }, (_, i) =>
    policy.engines.map(engine => ({
      world: 'ops', scenario: 'BUILD-SIM-DEVICE', engine: engine as 'legacy' | 'graph', seed: i + 1,
      expected: 'green' as const, actual: 'pass' as const, verdict: 'pass' as const,
      diffFirstLine: null, observedReason: null, dir: '', wallMs: 0,
    })),
  ).flat();
  const result = assessContractScenes(ordinary, { cellId: 'CELL', criterion: '', e4Line: null, prs: [{ pr, head }] },
    { summaries: [{ runId, summary: { scenarios } }], policy, sourceAt: () => 'export const scene = () => runScenario();' });
  expect(result.need).toBe('missing');
  if (result.need !== 'missing') return;
  expect(result.passedRows).toHaveLength(1);
  expect(JSON.parse(result.passedRows![0]!.text).world).toBe('ops');
  expect(result.request).toContain('desktop');
});
