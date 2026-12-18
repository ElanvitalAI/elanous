import { contractFromDocument, parseGoalContract, type GoalContract, type GoalProof } from '../goal-contract/index.js';
import { proofKey, sceneRef, type SettlementEvidence } from '../goal-contract/settled.js';
import { prCellBinding } from '../../land-graph/cell-link.js';
import type { ReviewFinding, ScenePass } from './proof.js';

export function reviewGoal(title: string, body: string, pr: number, head: string) {
  // Use the same board binding as post-implementation review. Standalone PRs can embed the goal.
  const { readBoardPointer } = require('../../ops-dashboard/current-version.js') as typeof import('../../ops-dashboard/current-version.js');
  const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
  const version = readBoardPointer();
  const items = version ? listChecklist(version).items : [];
  const binding = prCellBinding({ title, body }, items);
  const id = binding.declared[0] ?? binding.title[0];
  const cell = items.find(item => item.id === id);
  const goal = cell?.contract ? parseGoalContract(cell.contract) : contractFromDocument(cell?.body ?? '');
  const parsed = 'error' in goal && goal.missing ? contractFromDocument(body) : goal;
  if ('error' in parsed) return;
  const contract = parsed.value;
  if (contract.core.every(c => sceneRef(c.proof) && c.id !== 'C0')) return { contract };

  // The judge already knows how to verify focused tests, non-scene events and device availability.
  const { contractEvidence } = require('../requirement-judge/contract-evidence.js') as typeof import('../requirement-judge/contract-evidence.js');
  const { findSameHeadPregateReceipt } = require('../receipt/index.js') as typeof import('../receipt/index.js');
  const { seatStateRoot } = require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js');
  const receipt = contract.core.some(c => c.proof.kind === 'test') ? findSameHeadPregateReceipt(seatStateRoot(), pr, head) : null;
  const evidence = contractEvidence(contract, { sim: { need: 'none' },
    focusedTests: receipt?.focusedExit === 0 ? receipt.focused : [], eventReceipts: cell?.evidence?.split(/\r?\n/) });
  return { contract, evidence };
}

export function reviewGoalProof(contract: GoalContract, passes: ScenePass, evidence?: SettlementEvidence) {
  const verified = new Map<string, boolean>();
  const passed = (proof: GoalProof) => {
    const ref = sceneRef(proof);
    if (!ref) return false;
    if (!verified.has(ref)) verified.set(ref, passes(ref));
    return verified.get(ref)!;
  };
  const coreProofs = contract.core.map(({ id, proof }) => ({ id, proof,
    passed: evidence?.passedCoreRows?.has(id) || evidence?.passedProofs.has(proofKey(proof)) || passed(proof) }));
  const edges = contract.edges.filter(e => passed(e.proof));
  const prompt = [
    'Contract core claims and required proofs. Report new core defects, security-4 and contract contradictions as core.',
    ...contract.core.map(c => JSON.stringify([c.id, c.claim, c.proof.ref])),
    'Known edges with PASS proof. Do not repeat these findings.',
    ...edges.map(e => JSON.stringify([e.id, e.case, sceneRef(e.proof)])),
  ].join('\n');
  function match(text: string) {
    const rows = contract.edges.filter(e => [e.case, e.id, e.from_catalogue, `[${e.id}] ${e.case}`, `${e.id}: ${e.case}`].includes(text.trim()));
    return rows.length === 1 && edges.includes(rows[0]!) && !contract.core.some(c => c.claim === text.trim()) ? sceneRef(rows[0]!.proof) : undefined;
  }
  function apply(findings: ReviewFinding[], security: readonly string[], reviewedClear = false) {
    let closed = false;
    const classified: ReviewFinding[] = findings.map(f => {
      if (security.includes(f.text) || /\bcontradict(?:s|ion|ed|ing)?\b/i.test(f.text)) return { text: f.text, class: 'core' as const };
      const scene = match(f.text);
      if (!scene) return f;
      closed = true;
      return { text: f.text, class: 'edge', scene, fixed: true };
    });
    return { findings: classified, coreProofs, coreClear: (reviewedClear || closed || findings.length === 0) && coreProofs.every(p => p.passed)
      && !classified.some(f => f.class === 'core' && !f.fixed) && !security.length };
  }
  return { prompt, match, apply };
}
