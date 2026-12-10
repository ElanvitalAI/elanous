import { settledFromContract, type GoalContract, type SettlementEvidence } from '../../../kit/goal-contract/index.js';
import { contractEvidence } from '../../../kit/requirement-judge/contract-evidence.js';
import { assessCriterionForSign } from '../../../kit/requirement-judge/sign-decision.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SETTLED-FORMULA-ONE',
  title: 'The sign path names the first missing contract slot',
  async run(ctx) {
    const proof = { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } as const;
    const contract: GoalContract = {
      contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
      core: [{ id: 'C1', claim: 'The shared sign decision applies the settlement formula', security4: 'none', proof }],
      edges: [{ id: 'E1', case: 'One missing slot', expect: 'fixed', proof }],
      universe: [{ id: 'U1', universe: 'test', event: 'Submit a synthetic settlement request', proof }],
    };
    const evidence: SettlementEvidence = {
      passedProofs: new Set(['sim:supervisors/SETTLED-FORMULA-ONE']), reviewCoreClear: true, securityClear: true,
    };
    const sign = (value: GoalContract, proofEvidence: SettlementEvidence) => assessCriterionForSign({
      cellId: 'SETTLED-FORMULA-ONE', criterion: undefined, evidence: [],
      settlement: { contract: value, evidence: proofEvidence },
    }, { decompose: undefined, judge: undefined });
    const fail = (diff: string) => ({ ok: false as const, reason: 'settled-formula-one', diff });
    const missing: [string, GoalContract, SettlementEvidence][] = [
      ['core', { ...contract, core: [] }, evidence],
      ['sim', { ...contract, sim: undefined }, evidence],
      ['edges', { ...contract, edges: [] }, evidence],
      ['universe', { ...contract, universe: [] }, evidence],
      ['review_core', contract, { ...evidence, reviewCoreClear: false }],
      ['security', contract, { ...evidence, securityClear: false }],
    ];
    for (const [slot, value, proofEvidence] of missing) {
      const result = settledFromContract(value, proofEvidence);
      const decision = await sign(value, proofEvidence);
      if (result.settled || result.missing.join(',') !== slot || result.next !== (slot === 'security' ? 'Complete security review' : `Complete ${slot}`) ||
        decision.sign || decision.why !== result.next) return fail(JSON.stringify({ slot, result, decision }));
    }
    const severalMissing = { ...contract, sim: undefined, edges: [], universe: [] };
    const next = await sign(severalMissing, { ...evidence, securityClear: false });
    if (next.sign || next.why !== 'Complete sim') return fail(JSON.stringify(next));

    const synthetic = { kind: 'synthetic', ref: 'bun test synthetic.test.ts', status: 'exists' } as const;
    const shared = { ...contract, universe: [
      { id: 'U1', universe: 'test' as const, event: 'Inject a test event', proof: synthetic },
      { id: 'U2', universe: 'ops-synthetic' as const, event: 'Inject an ops event', proof: synthetic },
    ] };
    const receipts = ['test', 'ops-synthetic'].map(universe =>
      `E4 ${universe} 층 — runId ${universe} · 칸 SETTLED-FORMULA-ONE · 명령: bun test synthetic.test.ts · rc 0`);
    const evidenceFor = (eventReceipts: string[]) => contractEvidence(shared, {
      sim: { need: 'met', note: 'Scenario passed', rows: [{ id: 'SIM-SETTLED-FORMULA-ONE', text: 'Scenario passed' }] },
      focusedTests: [], eventReceipts, reviewCoreClear: true, securityClear: true,
    });
    const both = await sign(shared, evidenceFor(receipts));
    const one = await sign(shared, evidenceFor(receipts.slice(0, 1)));
    if (!both.sign || one.sign || one.why !== 'Complete universe') return fail(JSON.stringify({ both, one }));
    if (!settledFromContract(contract, evidence).settled || !(await sign(contract, evidence)).sign) return fail('Complete contract refused');
    ctx.recorder.event('contract-settlement', { refusedSlots: missing.map(([slot]) => slot), completeSigned: true });
    return { ok: true };
  },
}];
