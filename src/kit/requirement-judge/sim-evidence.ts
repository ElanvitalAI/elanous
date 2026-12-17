// Public entry point for simulation evidence used by the judge and its callers.
import { loadSimEvidencePolicy, type SimEvidencePolicy } from './sim-evidence-policy.js';
import { scenesInOwnDiff } from './sim-evidence-scenes.js';

export { assessSimEvidence } from './sim-evidence-assessment.js';
export type { MainRedScene, SimCarry, SimEvidenceInput, SimEvidenceResult, SimPrIn } from './sim-evidence-assessment.js';
export { DEFAULT_SIM_POLICY, loadSimEvidencePolicy, syntheticOrLiveMarker } from './sim-evidence-policy.js';
export type { SimEvidencePolicy } from './sim-evidence-policy.js';
export { DEVICE_SCENE, deviceWorldRegistered, gitSceneSourceAt, judgeHeadRef, SceneHeadUnavailable, sceneInjectedResultWhy, sceneModule, sceneRegisteredIn, scenesInOwnDiff, scenesNamed, simSceneIndex, simWorldScenes } from './sim-evidence-scenes.js';
export type { SceneSourceAt } from './sim-evidence-scenes.js';
export {
  currentSimE4Receipts, mainBaselineHead, parseSimE4Receipt, passingSimSeed, publishSimReceipt,
  readSimSummaries, scopedSeedVerdict, SIM_E4_PREFIX, simE4Receipt, simEvidenceRunRoot,
  simSummariesInText, simTestsInReceipt,
} from './sim-evidence-receipts.js';
export type { ScopedSeedVerdict, SimSummaryIn } from './sim-evidence-receipts.js';

/**
 * JUDGE-SCENE-FROM-PR-DIFF (11-30 01:4x · greens 1/h): the registered scene ids on the PR's OWN changed lines (`ownChange` =
 * src/kit/smart-merge/delta.ts ownChangeLines) inside the files under `policy.scenePaths` — a pack row `- id: X`, an expect key
 * `"<world>/X"`, the scene's own code. File headers and context are not read; a prose mention elsewhere never binds a scene.
 */
export function diffScenesOf(ownChange: string, index: ReadonlyMap<string, string>, policy: Pick<SimEvidencePolicy, 'scenePaths'> = loadSimEvidencePolicy()): string[] {
  return scenesInOwnDiff(ownChange, index, policy);
}
