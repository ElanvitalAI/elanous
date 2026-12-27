import { posix } from 'node:path';
import { sceneImportsTarget, type SceneReadCache } from '../principles-lint/core-edge-proof.js';
import type { GoalContract, GoalProof } from '../goal-contract/index.js';
import { proofKey, proofRows, sceneRef, type SettlementEvidence } from '../goal-contract/settled.js';
import { assessSimEvidence, DEVICE_SCENE, deviceWorldRegistered, simWorldScenes, type SimEvidenceResult } from './sim-evidence.js';
import { simWorldNames } from './sim-evidence-scenes.js';
import { redTestRefusal } from '../gate-desk/main-repair-proof.js';
import { validCheapReceipt } from '../gate-desk/cheap-check.js';
import { contractDocumentBlock } from '../goal-contract/index.js';
import type { Job } from '../gate-desk/index.js';
import { failingFile } from '../failure-inbox/close-evidence.js';

/** One E4 evidence-run line → its universe and command. `eln …` lines carry the label «증거 명령:»
 *  (JUDGE-EVIDENCE-ACCEPT-SIM-RUN); every older line says «명령:» — both read the same. */
export function e4ReceiptOf(line: string): { universe: string; command: string } | null {
  const match = /^E4 (test|sim|ops-synthetic) 층 — .* · (?:증거 )?명령: (.+) · rc 0(?:\s|$)/u.exec(line);
  return match ? { universe: match[1]!, command: match[2]! } : null;
}

/** The running build's scene registry by world (absent world = no set) — the judge butler's port may inject another. */
export type SceneWorlds = (world: string) => ReadonlySet<string> | undefined;

function registeredSceneIn(ref: string, byWorld: SceneWorlds): boolean {
  const [world, scene, extra] = ref.split('/');
  return !!world && !!scene && extra === undefined && byWorld(world)?.has(scene) === true;
}
/** Unary on purpose — it is passed to Array#filter (a second parameter would receive the index). */
function registeredScene(ref: string): boolean {
  return registeredSceneIn(ref, simWorldScenes);
}

/** CONTRACT-SCENE-PLANNED-NAME (12-22: 311 landed cells waited for a scene that was on main under another name): the drafter writes a
 *  planned scene as `supervisors/<cell>`, the PR ships it as `GOAL-<cell>-PROOF` or in the world it belongs to. A planned name
 *  (`status: new` · not registered · named after this cell) is read as the ONE registered scene named after this cell; two or none
 *  leave the row as written. Only the name is read differently: the scene still has to pass at the PR's head and exercise what the
 *  PR changed. The device and the stored contract are not touched. */
export function bindPlannedScenes(contract: GoalContract, cell: string, byWorld: SceneWorlds = simWorldScenes, worlds: readonly string[] = simWorldNames()): GoalContract {
  const stem = (name: string) => name.replace(/^GOAL-/u, '').replace(/-PROOF$/u, ''), own = stem(cell);
  const names = [own, `GOAL-${own}`, `${own}-PROOF`, `GOAL-${own}-PROOF`];
  const shipped = (world: string) => [...new Set([world, ...worlds])].flatMap(w => names.filter(n => byWorld(w)?.has(n)).map(n => `${w}/${n}`));
  const planned = new Map<string, string>();
  for (const { proof } of proofRows(contract)) {
    const [world, scene, extra] = proof.ref.split('/');
    if (proof.kind !== 'sim' || proof.status !== 'new' || !world || !scene || extra !== undefined || stem(scene) !== own || registeredSceneIn(proof.ref, byWorld)) continue;
    const hits = shipped(world);
    if (hits.length === 1) planned.set(proof.ref, hits[0]!);
  }
  if (!planned.size) return contract;
  const row = <T extends { proof: GoalProof }>(r: T): T => {
    const ref = sceneRef(r.proof), to = ref && planned.get(ref);
    return to ? { ...r, proof: { ...r.proof, ref: r.proof.ref.replace(ref!, to), planned: ref } } : r;
  };
  return { ...contract, core: contract.core.map(row), edges: contract.edges.map(row), ...(contract.universe ? { universe: contract.universe.map(row) } : {}) };
}

/** The parser-reserved row records device availability. Feature proofs still require their own receipts.
 *  JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE (대표 OP 12-12 정본): C0 is settled once its device world is on main — read at judge time
 *  from the row itself, whatever the stored `sim.status` / proof status say (121 stored 0.4.13 rows are never rewritten by hand; a
 *  door-written C0 on an existing device carries `status: exists`). A device with no world yet stays the cell's own work. */
function availableDeviceRow(contract: GoalContract) {
  return contract.core.find(row => {
    if (row.id !== 'C0' || row.security4 !== 'none' || row.proof.kind !== 'sim') return false;
    const [device, scene, extra] = row.proof.ref.split('/');
    return !!device && scene === DEVICE_SCENE && extra === undefined && row.claim === `build sim device ${device}` &&
      (!contract.sim || contract.sim.device === device) && deviceWorldRegistered(device);
  });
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
    sceneReadCache?: SceneReadCache;
    reviewCoreClear?: boolean;
    securityClear?: boolean;
    redTestJobs?: readonly Job[];
    redTestPrs?: readonly { pr: number; merged: boolean; landedHead: string | null; files: readonly string[] | null }[];
  },
): SettlementEvidence {
  const passedProofs = new Set<string>();
  const file = contract.red_test && failingFile({ kind: 'main-red', ref: contract.red_test });
  const redTestPassed = !!file && !!contract.red_test && (input.redTestPrs ?? []).some(pr => pr.merged && pr.landedHead && pr.files &&
    redTestRefusal({ id: contract.goal ?? '', kind: 'main-red', goal: contractDocumentBlock(contract) }, [],
      { number: pr.pr, head: pr.landedHead }, pr.files, input.redTestJobs ?? [], validCheapReceipt) === null);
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
  // Each question reads every expectation file on disk; the rows of one contract mostly name the same scene.
  const imports = new Map<string, boolean>();
  const importsTarget = (ref: string): boolean => { if (!imports.has(ref)) imports.set(ref, sceneImportsTarget({ kind: 'sim', ref, status: 'exists' }, input.paths ?? [], undefined, input.sceneReadCache)); return imports.get(ref)!; };
  for (const row of proofRows(contract)) {
    if (row === deviceRow) continue;
    const { proof } = row;
    const ref = sceneRef(proof);
    const simPassed = ref && registeredScene(ref) && passedScenes.has(ref) && importsTarget(ref);
    const testPassed = proof.kind === 'test' && input.focusedTests.includes(proof.ref);
    const eventPassed = proof.kind === 'synthetic' && !ref && (contract.red_test
      ? redTestPassed && proof.ref === `bun test ${file}` && (proof.command === undefined || proof.command === proof.ref)
      : receipts.some(receipt => receipt.command === (proof.command ?? proof.ref)));
    if (simPassed || testPassed || eventPassed) passedProofs.add(proofKey(proof));
  }
  // Evidence runs execute in the isolated test universe even for ops-synthetic rows.
  for (const row of contract.universe ?? []) {
    const { proof } = row;
    if (proof.kind === 'synthetic' && !sceneRef(proof) && (contract.red_test
      ? redTestPassed && proof.ref === `bun test ${file}` && (proof.command === undefined || proof.command === proof.ref)
      : receipts.some(receipt => (receipt.universe === row.universe ||
        (row.universe === 'ops-synthetic' && receipt.universe === 'test')) &&
        receipt.command === (proof.command ?? proof.ref)))) {
      passedUniverseRows.add(row.id);
    }
  }
  return {
    passedProofs, passedUniverseRows, redTestPassed, deviceRegistered: !!contract.sim && deviceWorldRegistered(contract.sim.device), ...(deviceRow ? { passedCoreRows: new Set([deviceRow.id]) } : {}), reviewCoreClear: input.reviewCoreClear, securityClear: input.securityClear,
    docsOnly: !!input.paths?.length && input.paths.every(path => posix.normalize(path).startsWith('docs/')),
  };
}

/** JUDGE-GREEN-ZERO-1209: the contract's sim proofs whose scene is not registered (planned «status: new» and never written) —
 *  no receipt can ever pass them, so the refusal names them as supply instead of a bare «Complete core». */
export function contractUnregisteredScenes(contract: GoalContract, worlds: SceneWorlds = simWorldScenes, cell?: string): string[] {
  return requiredSceneRefs(cell ? bindPlannedScenes(contract, cell, worlds) : contract).filter(ref => !registeredSceneIn(ref, worlds));
}

/** JUDGE-REFUSAL-KEY-SCENE-REGISTRY: the judge-time registration state of the contract's scene proofs — the set of required refs
 *  not yet registered in the running build's sim world packs. A rail update that registers a scene changes this value for THAT
 *  cell only (the install commit is not keyed — JUDGE-DOOR-BLOCK-REPEAT), so a carried «계약 장면 미등록» refusal and its door
 *  re-open on the next tick instead of riding the 180-min ceiling. '' = no contract or every scene registered. */
export function contractSceneRegistrationKey(contract: GoalContract | null | undefined, byWorld: SceneWorlds = simWorldScenes, cell?: string): string {
  if (!contract) return '';
  const read = cell ? bindPlannedScenes(contract, cell, byWorld) : contract;
  // what a planned name is read as is part of the key: `fleet/A` replaced by `ops/A` is another question for the judge
  const bound = proofRows(read).flatMap(({ proof }) => proof.planned ? [`${proof.planned}=${sceneRef(proof)}`] : []);
  return [...new Set([...contractUnregisteredScenes(read, byWorld), ...bound])].sort().join(',');
}

/** JUDGE-GREEN-ZERO-1209 ⊕ SECURITY-REVIEW-POST-LAND-ALIGN (대표 12-09 14:5x · #44674): the contract's security slot under the
 *  post-land window — no finding on any bound PR is clear (the security review comes after landing · score → FU), a
 *  reviewed-clear PR is clear as before. Before this every contract cell landed post-land missed «security» forever. */
export function contractSecurityClear(facts: readonly { securityClear?: boolean; securityPostLand?: boolean; securityFindings: readonly string[] }[]): boolean {
  return facts.length > 0 && facts.every(f => f.securityFindings.length === 0 && (f.securityClear === true || f.securityPostLand === true));
}

export function assessContractScenes(
  contract: GoalContract, input: Parameters<typeof assessSimEvidence>[0], deps: Parameters<typeof assessSimEvidence>[1], worlds: SceneWorlds = simWorldScenes,
): SimEvidenceResult {
  const claims = contract.core.map(row => row.claim).join('\n');
  return assessSimEvidence({ ...input, criterion: `${input.criterion}\n${claims}`, e4Line: null, requiredScenes: requiredSceneRefs(contract).filter(ref => registeredSceneIn(ref, worlds)) }, deps);
}
