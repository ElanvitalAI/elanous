// WEAK-PROOF-CLOSED-BY-NAMED-SCENE: does a scene that DIRECTOR named show the promise of a landing now? Only a sealed machine proof answers:
// red without the product change, green on a main that has the landing. Every other answer, an unreadable store or git included, is no.
import { statSync } from 'node:fs';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { undoStoreRoot } from '../undo-records/store.js';
import { proofHolds, proofsFile, readProofRecords, type CellProof } from './index.js';

let kept: { readonly key: string; readonly newest: ReadonlyMap<string, CellProof> } | undefined;
/** The newest proof of each scene. One that could not be measured says nothing and hides no older one. */
function newestProofs(root: string): ReadonlyMap<string, CellProof> {
  const st = statSync(proofsFile(root)), key = `${root}\0${st.size}\0${st.mtimeMs}`;
  if (kept?.key === key) return kept.newest;
  const newest = new Map<string, CellProof>();
  for (const r of readProofRecords(root)) if (r.kind === 'proof' && r.outcome !== 'cannot-measure') for (const scene of r.scenes) newest.set(scene, r);
  kept = { key, newest };
  return newest;
}

/** Is the squash commit of this PR in the history of that main? */
const hasLanding = (git: GitRun, main: string, pr: number): boolean => {
  const log = git(['log', '--first-parent', '--fixed-strings', `--grep=(#${pr})`, '--format=%s', main]);
  return log.status === 0 && log.stdout.split('\n').some(subject => subject.endsWith(`(#${pr})`));
};

export function namedSceneGreen(repo: string, pr: number, scene: string, storeRoot: () => string = undoStoreRoot, git: GitRun = gitAt(repo)): boolean {
  try {
    const proof = newestProofs(storeRoot()).get(scene);
    return !!proof && proofHolds(proof) && hasLanding(git, proof.main, pr);
  } catch { return false; }
}
