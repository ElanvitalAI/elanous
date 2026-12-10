import { posix } from 'node:path';
import { sceneImportsTarget } from '../principles-lint/core-edge-proof.js';
import type { GoalContract } from '../goal-contract/index.js';
import { proofKey, proofRows, sceneRef, type SettlementEvidence } from '../goal-contract/settled.js';
import { assessSimEvidence, simSceneIndex, type SimEvidenceResult } from './sim-evidence.js';

export function contractSceneIds(contract: GoalContract): string[] {
  const index = simSceneIndex();
  return [...new Set(proofRows(contract).flatMap(({ proof }) => {
    const [world, scene] = sceneRef(proof)?.split('/') ?? [];
    return scene && index.get(scene) === world ? [scene] : [];
  }))];
}

export function contractEvidence(
  contract: GoalContract,
  input: {
    sim: SimEvidenceResult;
    focusedTests: readonly string[];
    eventReceipts?: readonly string[];
    paths?: readonly string[] | null;
    reviewCoreClear?: boolean;
    securityClear?: boolean;
  },
): SettlementEvidence {
  const passedProofs = new Set<string>();
  const passedUniverseRows = new Set<string>();
  const receipts = (input.eventReceipts ?? []).flatMap(line => {
    const match = /^E4 (test|sim|ops-synthetic) 층 — .* · 명령: (.+) · rc 0(?:\s|$)/u.exec(line);
    return match ? [{ universe: match[1], command: match[2] }] : [];
  });
  const index = simSceneIndex();
  const rows = input.sim.need === 'met' ? input.sim.rows : input.sim.need === 'missing' ? input.sim.passedRows ?? [] : [];
  const passedScenes = new Set(rows.map(row => row.id));
  for (const { proof } of proofRows(contract)) {
    const [world, scene] = sceneRef(proof)?.split('/') ?? [];
    const simPassed = scene && index.get(scene) === world && passedScenes.has(`SIM-${scene}`) &&
      sceneImportsTarget({ kind: 'sim', ref: `${world}/${scene}`, status: 'exists' }, input.paths ?? []);
    const testPassed = proof.kind === 'test' && input.focusedTests.includes(proof.ref);
    const eventPassed = proof.kind === 'synthetic' && !scene &&
      receipts.some(receipt => receipt.command === (proof.command ?? proof.ref));
    if (simPassed || testPassed || eventPassed) passedProofs.add(proofKey(proof));
  }
  for (const row of contract.universe ?? []) {
    const { proof } = row;
    if (proof.kind === 'synthetic' && !sceneRef(proof) &&
      receipts.some(receipt => receipt.universe === row.universe && receipt.command === (proof.command ?? proof.ref))) {
      passedUniverseRows.add(row.id);
    }
  }
  return {
    passedProofs, passedUniverseRows, reviewCoreClear: input.reviewCoreClear, securityClear: input.securityClear,
    docsOnly: !!input.paths?.length && input.paths.every(path => posix.normalize(path).startsWith('docs/')),
  };
}

/** JUDGE-GREEN-ZERO-1209: the contract's sim proofs whose scene is not registered (planned «status: new» and never written) —
 *  no receipt can ever pass them, so the refusal names them as supply instead of a bare «Complete core». */
export function contractUnregisteredScenes(contract: GoalContract, index: ReadonlyMap<string, string> = simSceneIndex()): string[] {
  return [...new Set(proofRows(contract).flatMap(({ proof }) => {
    const ref = sceneRef(proof);
    if (!ref) return [];
    const [world, scene] = ref.split('/');
    return scene && index.get(scene) === world ? [] : [ref];
  }))];
}

/** JUDGE-GREEN-ZERO-1209 ⊕ SECURITY-REVIEW-POST-LAND-ALIGN (대표 12-09 14:5x · #44674): the contract's security slot under the
 *  post-land window — no finding on any bound PR is clear (the security review comes after landing · score → FU), a
 *  reviewed-clear PR is clear as before. Before this every contract cell landed post-land missed «security» forever. */
export function contractSecurityClear(facts: readonly { securityClear?: boolean; securityPostLand?: boolean; securityFindings: readonly string[] }[]): boolean {
  return facts.length > 0 && facts.every(f => f.securityFindings.length === 0 && (f.securityClear === true || f.securityPostLand === true));
}

export function assessContractScenes(
  contract: GoalContract, input: Parameters<typeof assessSimEvidence>[0], deps: Parameters<typeof assessSimEvidence>[1],
): SimEvidenceResult {
  return assessSimEvidence({ ...input, criterion: '', e4Line: null, requiredScenes: contractSceneIds(contract) }, deps);
}
