import { describe, expect, test } from 'bun:test';
import { compareContracts, parseLearnedFacts, checkReplanBudget } from '../../../kit/goal-contract/replan.js';
import { verifyContractProofs } from '../../../land-graph/goal-flow/proofs.js';
import { baseContract, runGoalReplanWalk, simWorldScenarios } from './goal-replan.js';
import { simWorldScenarios as supervisorScenarios } from '../supervisors/REBUILD-PR-51757-PROOF.js';

describe('GOAL-REPLAN', () => {
  for (const scene of simWorldScenarios) {
    test(scene.id, async () => {
      const outcome = await scene.run({ universeRoot: process.cwd(), seed: 1, recorder: { event: () => {} } } as never);
      const res = outcome.ok ? { ...outcome, diff: undefined, reason: undefined } : outcome;
      expect(res.ok, res.diff ?? res.reason).toBe(true);
    });
  }

  test('supervisor records the real replan scenario outcomes', async () => {
    const events: Array<{ name: string; data: unknown }> = [];
    const result = await supervisorScenarios[0]!.run({
      universeRoot: process.cwd(), seed: 1,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
    } as never);
    expect(result.ok).toBe(true);
    expect(events).toEqual([{ name: 'supervisors.goal-replan-proof', data: { results: [
      { id: 'GOAL-REPLAN-WEAKENED-PROOF-TO-TC', ok: true },
      { id: 'GOAL-REPLAN-CONCURRENT-RETRY', ok: true },
      { id: 'GOAL-REPLAN-NO-ANSWER-KEEPS-OLD', ok: true },
      { id: 'GOAL-REPLAN-OLD-PR-PROOF-GATE', ok: true },
      { id: 'GOAL-REPLAN-BUDGET-AND-FACTS', ok: true },
    ] } }]);
  });

  test('replanned contract is checked again on the repaired head', async () => {
    const before = baseContract();
    const after = baseContract({ edges: [...before.edges, {
      id: 'E2', case: 'Additional coverage', expect: 'fixed',
      proof: { kind: 'sim', ref: 'supervisors/NEW-PROOF', status: 'new' },
    }] });
    const result = await runGoalReplanWalk({
      initialContract: before, draftedContract: after, failGate: 'review', staleOnce: true,
      passedProofsOnHead: head => new Set(head.startsWith('1')
        ? ['supervisors/GOAL-REPLAN-CORE', 'src/ux-sim/sim-world/land/goal-replan.test.ts']
        : ['supervisors/GOAL-REPLAN-CORE', 'src/ux-sim/sim-world/land/goal-replan.test.ts', 'supervisors/NEW-PROOF']),
    });
    expect(result.end).toBe('shadow');
    expect(result.rev).toBe(3);
    expect(result.contract.edges).toEqual(after.edges);
    expect(result.rows.filter(row => ['review', 'replan', 'second-look', 'repair', 'proofs', 'land'].includes(row.node))
      .map(row => [row.node, row.outcome, row.head])).toEqual([
      ['proofs', 'ok', '1111111111111111111111111111111111111111'],
      ['review', 'red', '1111111111111111111111111111111111111111'],
      ['replan', 'changed', '1111111111111111111111111111111111111111'],
      ['second-look', 'ok', '1111111111111111111111111111111111111111'],
      ['repair', 'ok', '2222222222222222222222222222222222222222'],
      ['proofs', 'ok', '2222222222222222222222222222222222222222'],
      ['review', 'ok', '2222222222222222222222222222222222222222'],
      ['land', 'shadow', '2222222222222222222222222222222222222222'],
    ]);
    expect(result.rows.find(row => row.node === 'proofs' && row.head?.startsWith('2'))?.why)
      .toContain('verified 3 proof(s) on 222222222222');
  });

  test('compareContracts classifies person, tc, and graph changes deterministically', () => {
    const before = baseContract();
    expect(compareContracts(before, baseContract()).authority).toBe('none');

    // Person: changing core claim or security4
    const claimChanged = baseContract({
      core: [{ ...before.core[0]!, claim: 'Different purpose' }],
    });
    expect(compareContracts(before, claimChanged).authority).toBe('person');

    const secChanged = baseContract({
      core: [{ ...before.core[0]!, security4: 'authz' }],
    });
    expect(compareContracts(before, secChanged).authority).toBe('person');

    // TC: lowering proof kind (sim -> test) or reducing seeds
    const loweredKind = baseContract({
      core: [{ ...before.core[0]!, proof: { kind: 'test', ref: 'src/a.test.ts', status: 'new' } }],
    });
    expect(compareContracts(before, loweredKind).authority).toBe('tc');

    const reducedSeeds = baseContract({ proof_budget: { scenes_max: 2, seeds: 1 } });
    expect(compareContracts(before, reducedSeeds).authority).toBe('tc');

    // Graph: upgrading test -> sim on an edge
    const upgradedEdge = baseContract({
      edges: [{ ...before.edges[0]!, proof: { kind: 'sim', ref: 'supervisors/REBUILD-PR-51757-PROOF', status: 'new' } }],
    });
    const cmp = compareContracts(before, upgradedEdge);
    expect(cmp.authority).toBe('graph');
    expect(cmp.replacedProofs.length).toBe(1);
    expect(cmp.replacedProofs[0]!.oldPreserved).toBe(false);
  });

  test('verifyContractProofs returns proof-fail naming failing proofs and ignores universe events', async () => {
    const contract = baseContract();
    const failed = await verifyContractProofs(contract, 'a'.repeat(40), {
      checkSimScene: async () => ({ status: 'pass' }),
      checkTestFile: async () => ({ status: 'fail', why: '1 test failed' }),
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.code).toBe('proof-fail');
      expect(failed.why).toContain('goal-replan.test.ts');
    }

    const ok = await verifyContractProofs(contract, 'a'.repeat(40), {
      checkSimScene: async () => ({ status: 'pass' }),
      checkTestFile: async () => ({ status: 'pass' }),
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.evidence).toContain('universe: U1:');
  });

  test('second-look explicit rejection routes to person without writing contract', async () => {
    const before = baseContract();
    const after = baseContract({
      edges: [
        ...before.edges,
        { id: 'E2', case: 'Added edge', expect: 'fixed', proof: { kind: 'sim', ref: 'supervisors/NEW', status: 'new' } },
      ],
    });
    const r = await runGoalReplanWalk({
      initialContract: before,
      draftedContract: after,
      failGate: 'review',
      secondLookVerdict: { ok: false, brain: 'claude-reviewer', why: 'weakens intent' },
    });
    expect(r.end).toBe('person');
    expect(r.rev).toBe(1);
  });

  test('parseLearnedFacts and checkReplanBudget enforce grounding and limits', () => {
    expect(parseLearnedFacts('not json')).toEqual([]);
    expect(checkReplanBudget({ replanCount: 0, sameReasonCount: 0 }).action).toBe('allow');
  });
});
