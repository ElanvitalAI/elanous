// Public entry point for simulation evidence used by the judge and its callers.
import { loadSimEvidencePolicy, type SimEvidencePolicy } from './sim-evidence-policy.js';
import { scenesInOwnDiff } from './sim-evidence-scenes.js';

export { assessSimEvidence } from './sim-evidence-assessment.js';
export { checkoutSourceAtRoot } from './sim-evidence-assessment.js';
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

/** SIGN-CACHE-SCENE-NAMES: every name the lines diffScenesOf reads could bind once it is registered — the same files, lines and token
 *  boundaries, without a registry. A later registration can change this PR's diffScenes only when its id is one of these.
 *  Over `max` names = undefined (unknown · the caller stays conservative). */
export function sceneDiffNames(ownChange: string, policy: Pick<SimEvidencePolicy, 'scenePaths'> = loadSimEvidencePolicy(), max = 4000): string[] | undefined {
  const names = new Set<string>();
  let on = false;
  for (const line of ownChange.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const path = /^diff --git a\/(\S+) b\//u.exec(line)?.[1] ?? '';
      on = !path.endsWith('.test.ts') && policy.scenePaths.some(p => path.startsWith(p));
    } else if (on && !line.startsWith('+++') && !line.startsWith('---') && (line.startsWith('+') || line.startsWith('-'))) {
      for (const name of line.slice(1).match(/[A-Za-z0-9_-]+/gu) ?? []) if (sceneNameComparable(name)) names.add(name);
      if (names.size > max) return undefined;
    }
  }
  return [...names].sort();
}
/** A registry id sceneDiffNames can hold as one whole token: it has a capital, a digit or a joined word. 12-23: one id in small
 *  letters could not be compared, so its registration dropped the fact rows of every PR that touches a scene file (273 rows). */
export const sceneNameComparable = (id: string): boolean => /^[A-Za-z0-9_-]+$/u.test(id) && /[A-Z0-9]|[a-z][_-][a-z]/u.test(id);
