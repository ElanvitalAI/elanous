import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { GoalContract, GoalProof } from './index.js';

export interface SettlementEvidence {
  readonly passedCoreRows?: ReadonlySet<string>;
  readonly passedProofs: ReadonlySet<string>;
  readonly passedUniverseRows?: ReadonlySet<string>;
  readonly reviewCoreClear?: boolean;
  readonly securityClear?: boolean;
  readonly docsOnly?: boolean;
}

export const proofKey = (proof: GoalProof): string => `${proof.kind}:${proof.ref}`;

const checks = {
  core: (contract: GoalContract, evidence: SettlementEvidence) => contract.core.length > 0 && contract.core.every(row =>
    evidence.passedCoreRows?.has(row.id) || evidence.passedProofs.has(proofKey(row.proof))),
  sim: (contract: GoalContract, evidence: SettlementEvidence) => {
    if (!contract.sim) return false;
    const prefix = `${contract.sim.device}/`;
    return contract.core.some(row => evidence.passedCoreRows?.has(row.id) && sceneRef(row.proof)?.startsWith(prefix)) ||
      proofRows(contract).some(row => sceneRef(row.proof)?.startsWith(prefix) && evidence.passedProofs.has(proofKey(row.proof)));
  },
  edges: (contract: GoalContract, evidence: SettlementEvidence) => !contract.edges_none_reason && allPassed(contract.edges, evidence),
  universe: (contract: GoalContract, evidence: SettlementEvidence) => !!contract.universe?.length && contract.universe.every(row =>
    row.proof.kind === 'synthetic' && !sceneRef(row.proof)
      ? evidence.passedUniverseRows?.has(row.id) === true
      : evidence.passedProofs.has(proofKey(row.proof))),
  review_core: (_: GoalContract, evidence: SettlementEvidence) => evidence.reviewCoreClear === true,
  security: (_: GoalContract, evidence: SettlementEvidence) => evidence.securityClear === true,
};

type Slot = keyof typeof checks;
const policy = (() => {
  try { return parse(readFileSync(new URL('../../../graphs/policies/goal-contract.yaml', import.meta.url), 'utf8')); }
  catch { return null; }
})();
const order = (() => {
  const settled: unknown = policy?.settled;
  if (!Array.isArray(settled) || settled.length !== Object.keys(checks).length ||
    new Set(settled).size !== settled.length || settled.some(slot => typeof slot !== 'string' || !Object.hasOwn(checks, slot))) return null;
  return settled as Slot[];
})();

function allPassed(rows: readonly { proof: GoalProof }[], evidence: SettlementEvidence): boolean {
  return rows.length > 0 && rows.every(row => evidence.passedProofs.has(proofKey(row.proof)));
}

export function proofRows(contract: GoalContract) {
  return [...contract.core, ...contract.edges, ...(contract.universe ?? [])];
}

export function sceneRef(proof: GoalProof): string | undefined {
  if (proof.kind === 'sim') return proof.ref;
  if (proof.kind === 'synthetic') return /^(?:eln|elanous) sim run ['"]?([\w-]+\/[A-Z][A-Z0-9-]*)\b/.exec(proof.ref)?.[1];
}

export function settledFromContract(contract: GoalContract, evidence: SettlementEvidence) {
  if (!order) return { settled: false, missing: ['policy'], next: 'Repair the settled policy' };
  const docsScene = evidence.docsOnly && contract.edges_none_reason && contract.core.some(row =>
    row.proof.kind === 'sim' && row.proof.status === 'exists' && row.proof.ref === policy?.docs_check_scene && evidence.passedProofs.has(proofKey(row.proof)));
  const missing = order.filter(slot => !(docsScene && (slot === 'sim' || slot === 'edges' || slot === 'universe')) && !checks[slot](contract, evidence));
  return { settled: !missing.length, missing, next: missing[0] === 'security' ? 'Complete security review' : missing.length ? `Complete ${missing[0]}` : null };
}
