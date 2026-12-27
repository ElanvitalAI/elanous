// GOAL-REPLAN proofs gate (내부 문서 `GOAL-CONTRACT` §4.5 item 4 & 10) —
// judges every PR against the cell's current contract: all required sim scenes and test files
// must pass on the PR's current head before review. Universe events are named for post-install checks.
import type { GoalContract, GoalProof } from '../../kit/goal-contract/index.js';
import type { FlowAnswer } from './index.js';

export interface RequiredProof {
  readonly id: string;
  readonly kind: GoalProof['kind'];
  readonly ref: string;
  readonly command?: string;
}

export interface CollectedProofs {
  readonly required: readonly RequiredProof[];
  readonly universeNames: readonly string[];
}

export type ProofVerdict =
  | { readonly status: 'pass'; readonly evidence?: string }
  | { readonly status: 'fail'; readonly why: string }
  | { readonly status: 'pending'; readonly why?: string };

export interface ProofCheckPorts {
  checkSimScene(ref: string, head: string): Promise<ProofVerdict>;
  checkTestFile(ref: string, head: string, command?: string): Promise<ProofVerdict>;
}

/** Extract all core + edge proofs that must pass on the PR head, plus universe event names. */
export function collectContractProofs(contract: GoalContract): CollectedProofs {
  const required: RequiredProof[] = [];
  const seen = new Set<string>();
  for (const row of [...contract.core, ...contract.edges]) {
    const key = `${row.proof.kind}:${row.proof.ref}`;
    if (seen.has(key)) continue;
    seen.add(key);
    required.push({
      id: row.id,
      kind: row.proof.kind,
      ref: row.proof.ref,
      ...(row.proof.command ? { command: row.proof.command } : {}),
    });
  }
  const universeNames = (contract.universe ?? []).map(u => `${u.id}:${u.proof.ref}`);
  return { required, universeNames };
}

/** Verify all required sim and test proofs of `contract` on `head`. */
export async function verifyContractProofs(
  contract: GoalContract,
  head: string,
  ports: ProofCheckPorts,
): Promise<FlowAnswer> {
  const { required, universeNames } = collectContractProofs(contract);
  const failed: string[] = [];
  const pending: string[] = [];
  const passed: string[] = [];

  for (const item of required) {
    if (item.kind === 'sim') {
      const res = await ports.checkSimScene(item.ref, head);
      if (res.status === 'fail') failed.push(`${item.id}(${item.ref}): ${res.why}`);
      else if (res.status === 'pending') pending.push(`${item.id}(${item.ref})${res.why ? `: ${res.why}` : ''}`);
      else passed.push(item.ref);
    } else if (item.kind === 'test') {
      const res = await ports.checkTestFile(item.ref, head, item.command);
      if (res.status === 'fail') failed.push(`${item.id}(${item.ref}): ${res.why}`);
      else if (res.status === 'pending') pending.push(`${item.id}(${item.ref})${res.why ? `: ${res.why}` : ''}`);
      else passed.push(item.ref);
    } else {
      passed.push(item.ref);
    }
  }

  if (failed.length) {
    return { ok: false, code: 'proof-fail', why: `proof-fail: ${failed.join(' · ')}` };
  }
  if (pending.length) {
    return { ok: false, code: 'pending', why: `waiting for proofs on ${head.slice(0, 12)}: ${pending.join(' · ')}` };
  }
  const uni = universeNames.length ? ` · universe: ${universeNames.join(', ')}` : '';
  return { ok: true, evidence: `verified ${passed.length} proof(s) on ${head.slice(0, 12)}${uni}` };
}
