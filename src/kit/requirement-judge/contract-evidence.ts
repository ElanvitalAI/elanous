import { posix } from 'node:path';
import { sceneImportsTarget } from '../principles-lint/core-edge-proof.js';
import type { GoalContract } from '../goal-contract/index.js';
import { proofKey, proofRows, sceneRef, type SettlementEvidence } from '../goal-contract/settled.js';
import { assessSimEvidence, simWorldScenes, type SimEvidenceResult } from './sim-evidence.js';

/** One E4 evidence-run line → its universe and command. `eln …` lines carry the label «증거 명령:»
 *  (JUDGE-EVIDENCE-ACCEPT-SIM-RUN); every older line says «명령:» — both read the same. */
export function e4ReceiptOf(line: string): { universe: string; command: string } | null {
  const match = /^E4 (test|sim|ops-synthetic) 층 — .* · (?:증거 )?명령: (.+) · rc 0(?:\s|$)/u.exec(line);
  return match ? { universe: match[1]!, command: match[2]! } : null;
}

function registeredScene(ref: string): boolean {
  const [world, scene, extra] = ref.split('/');
  return !!world && !!scene && extra === undefined && simWorldScenes(world)?.has(scene) === true;
}

/** The parser-reserved row records device availability. Feature proofs still require their own receipts. */
function availableDeviceRow(contract: GoalContract) {
  if (contract.sim?.status !== 'new') return undefined;
  const { device } = contract.sim;
  if (!simWorldScenes(device)) return undefined;
  return contract.core.find(row => row.id === 'C0' && row.claim === `build sim device ${device}` &&
    row.security4 === 'none' && row.proof.kind === 'sim' && row.proof.ref === `${device}/BUILD-SIM-DEVICE`);
}

function requiredSceneRefs(contract: GoalContract): string[] {
  const deviceRow = availableDeviceRow(contract);
  return [...new Set(proofRows(contract).flatMap(row => {
    const ref = sceneRef(row.proof);
    return row !== deviceRow && ref ? [ref] : [];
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
  const receipts = (input.eventReceipts ?? []).flatMap(line => { const r = e4ReceiptOf(line); return r ? [r] : []; });
  const deviceRow = availableDeviceRow(contract);
  const rows = input.sim.need === 'met' ? input.sim.rows : input.sim.need === 'missing' ? input.sim.passedRows ?? [] : [];
  const passedScenes = new Set<string>();
  for (const row of rows) {
    if (!row.id.startsWith('SIM-')) continue;
    try {
      const data = JSON.parse(row.text);
      if (typeof data?.world === 'string' && row.id === `SIM-${data.scene}`) passedScenes.add(`${data.world}/${data.scene}`);
    } catch { /* a non-structured row cannot prove a contract scene */ }
  }
  for (const row of proofRows(contract)) {
    if (row === deviceRow) continue;
    const { proof } = row;
    const ref = sceneRef(proof);
    const simPassed = ref && registeredScene(ref) && passedScenes.has(ref) &&
      sceneImportsTarget({ kind: 'sim', ref, status: 'exists' }, input.paths ?? []);
    const testPassed = proof.kind === 'test' && input.focusedTests.includes(proof.ref);
    const eventPassed = proof.kind === 'synthetic' && !ref &&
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
    passedProofs, passedUniverseRows, ...(deviceRow ? { passedCoreRows: new Set([deviceRow.id]) } : {}), reviewCoreClear: input.reviewCoreClear, securityClear: input.securityClear,
    docsOnly: !!input.paths?.length && input.paths.every(path => posix.normalize(path).startsWith('docs/')),
  };
}

/** JUDGE-GREEN-ZERO-1209: the contract's sim proofs whose scene is not registered (planned «status: new» and never written) —
 *  no receipt can ever pass them, so the refusal names them as supply instead of a bare «Complete core». */
export function contractUnregisteredScenes(contract: GoalContract): string[] {
  return requiredSceneRefs(contract).filter(ref => !registeredScene(ref));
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
  return assessSimEvidence({ ...input, criterion: '', e4Line: null, requiredScenes: requiredSceneRefs(contract).filter(registeredScene) }, deps);
}
