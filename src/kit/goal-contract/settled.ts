import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { GoalContract, GoalProof } from './index.js';

export interface SettlementEvidence {
  readonly redTestPassed?: boolean;
  readonly passedCoreRows?: ReadonlySet<string>;
  readonly passedProofs: ReadonlySet<string>;
  readonly passedUniverseRows?: ReadonlySet<string>;
  /** Scene receipts establish that a run passed, not that it measured a particular row. */
  readonly passedSceneRows?: ReadonlySet<string>;
  /** The world the contract names as its sim device is on main. */
  readonly deviceRegistered?: boolean;
  readonly reviewCoreClear?: boolean;
  readonly securityClear?: boolean;
  readonly docsOnly?: boolean;
  /** Edges and events copied from other cells (`copiedRowIds`): left to a follow-up, never asked for here. A core row is never among them. */
  readonly followUpRows?: ReadonlySet<string>;
}

export const proofKey = (proof: GoalProof): string => `${proof.kind}:${proof.ref}`;

const rowPassed = (row: { id: string; proof: GoalProof }, evidence: SettlementEvidence): boolean =>
  sceneRef(row.proof) ? evidence.passedProofs.has(proofKey(row.proof)) && evidence.passedSceneRows?.has(row.id) === true
    : evidence.passedProofs.has(proofKey(row.proof));

const checks = {
  core: (contract: GoalContract, evidence: SettlementEvidence) => contract.core.length > 0 && contract.core.every(row =>
    evidence.passedCoreRows?.has(row.id) || rowPassed(row, evidence)),
  sim: (contract: GoalContract, evidence: SettlementEvidence) => {
    if (!contract.sim) return false;
    if (contract.red_test) return evidence.redTestPassed === true && evidence.deviceRegistered === true;
    return contract.core.some(row => evidence.passedCoreRows?.has(row.id) && onDevice(contract, evidence, row.proof)) ||
      proofRows(contract).some(row => onDevice(contract, evidence, row.proof) && evidence.passedProofs.has(proofKey(row.proof)));
  },
  edges: (contract: GoalContract, evidence: SettlementEvidence) => !!contract.fault_without_edge || !contract.edges_none_reason && contract.edges.length > 0 && contract.edges.every(row => evidence.followUpRows?.has(row.id) || rowPassed(row, evidence)),
  universe: (contract: GoalContract, evidence: SettlementEvidence) => !!contract.universe?.length && contract.universe.every(row => evidence.followUpRows?.has(row.id) ||
    (row.proof.kind === 'synthetic' && !sceneRef(row.proof)
      ? evidence.passedUniverseRows?.has(row.id) === true
      : rowPassed(row, evidence))),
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

/** A proof on the contract's device. A scene planned there that shipped in another world counts while the device's world is on main. */
function onDevice(contract: GoalContract, evidence: SettlementEvidence, proof: GoalProof): boolean {
  const prefix = `${contract.sim?.device}/`;
  return !!sceneRef(proof)?.startsWith(prefix) || (evidence.deviceRegistered === true && !!proof.planned?.startsWith(prefix));
}

export function proofRows(contract: GoalContract) {
  return [...contract.core, ...contract.edges, ...(contract.universe ?? [])];
}

export function sceneRef(proof: GoalProof): string | undefined {
  // The whole command of exactly one scene names that scene. Anything more in it (a second run, a flag that changes the result) stays unread, so nothing asked for is dropped.
  if (proof.kind === 'sim') return /^(?:eln|elanous) sim run (['"]?)([\w-]+\/[A-Z][A-Z0-9-]*)\1(?:\s+--cell\s+[A-Z][A-Z0-9-]*)?\s*$/.exec(proof.ref)?.[2] ?? proof.ref;
  if (proof.kind === 'synthetic') return /^(?:eln|elanous) sim run ['"]?([\w-]+\/[A-Z][A-Z0-9-]*)\b/.exec(proof.ref)?.[1];
}

/** JUDGE-SIGN-BUDGET-REFUSAL-CACHE C3 (12-16 00:52 tick: 62 «Complete review_core» · 36 «Complete core» · 16 «Complete sim»
 *  refusal rows named no item): the contract items behind one missing settlement slot — row id ⊕ proof kind ⊕ scene ref — so the
 *  refusal says what to supply. review_core / security name the review the slot waits for (the caller adds the PR heads). */
export function settlementGaps(contract: GoalContract, evidence: SettlementEvidence, slot: string): string[] {
  const clip = (s: string): string => (s.length > 80 ? `${s.slice(0, 79)}…` : s);
  const item = (row: { id: string; proof: GoalProof }): string => `${row.id} ${row.proof.kind} ${clip(sceneRef(row.proof) ?? row.proof.ref)}`;
  const passed = (row: { id: string; proof: GoalProof }): boolean => rowPassed(row, evidence);
  switch (slot) {
    case 'core':
      return contract.core.length ? contract.core.filter(row => !evidence.passedCoreRows?.has(row.id) && !passed(row)).map(item) : ['no core row'];
    case 'sim': {
      if (!contract.sim) return ['no sim device'];
      const prefix = `${contract.sim.device}/`;
      const rows = proofRows(contract).filter(row => onDevice(contract, evidence, row.proof));
      return rows.length ? rows.map(row => `${item(row)} scene receipt`) : [`no proof row names a ${prefix} scene`];
    }
    case 'edges':
      if (contract.edges_none_reason) return ['edges_none_reason set — no edge proof'];
      return contract.edges.length ? contract.edges.filter(row => !evidence.followUpRows?.has(row.id) && !passed(row)).map(item) : ['no edge row'];
    case 'universe':
      if (!contract.universe?.length) return ['no universe row'];
      return contract.universe.filter(row => !evidence.followUpRows?.has(row.id) && (row.proof.kind === 'synthetic' && !sceneRef(row.proof)
        ? evidence.passedUniverseRows?.has(row.id) !== true : !passed(row)))
        .map(row => `${item(row)} ${row.universe} receipt`);
    case 'review_core': return ['r1 core review clear'];
    case 'security': return ['security review clear'];
    default: return [];
  }
}

export function settledFromContract(contract: GoalContract, evidence: SettlementEvidence) {
  if (!order) return { settled: false, missing: ['policy'], next: 'Repair the settled policy' };
  const docsScene = evidence.docsOnly && contract.edges_none_reason && contract.core.some(row =>
    row.proof.kind === 'sim' && row.proof.status === 'exists' && row.proof.ref === policy?.docs_check_scene && rowPassed(row, evidence));
  const missing = order.filter(slot => !(docsScene && (slot === 'sim' || slot === 'edges' || slot === 'universe')) && !checks[slot](contract, evidence));
  return { settled: !missing.length, missing, next: missing[0] === 'security' ? 'Complete security review' : missing.length ? `Complete ${missing[0]}` : null };
}
