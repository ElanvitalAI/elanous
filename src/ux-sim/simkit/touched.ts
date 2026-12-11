// `eln sim run --touched [--base origin/main]` — the registered scenes a change touches, run through SimKit (pregate light ·
// child-harness sim-evidence step). Same extraction the judge uses for a PR (sim-evidence.ts diffScenesOf · JUDGE-SCENE-FROM-PR-DIFF):
// a scene counts only when its id is on the change's own lines inside the world's pack / expect / scene files.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { diffScenesOf, loadSimEvidencePolicy, simSceneIndex } from '../../kit/requirement-judge/sim-evidence.js';
import { desktopPrScenes } from '../sim-world/desktop/simkit-design-ab.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

export interface TouchedScenes {
  readonly base: string;
  /** world → scene ids (sorted). */
  readonly byWorld: Readonly<Record<string, readonly string[]>>;
  readonly total: number;
  /** judging.sim_evidence.diff_scenes_max — over it the judge binds none, so the kit runs none and says so. */
  readonly cap: number;
}

/** Diff of this checkout (working tree included) against merge-base(base). Pure over `diff` (⊕ `files`) when given (tests).
 *  A desktop PR (judging.sim_evidence.desktop_pr) also binds its design·desktop scenes by changed-file stem. */
export function touchedSimScenes(base: string, options: { readonly cwd?: string; readonly diff?: string; readonly files?: readonly string[]; readonly index?: ReadonlyMap<string, string> } = {}): TouchedScenes {
  const cwd = options.cwd ?? REPO_ROOT;
  let diff = options.diff;
  let files = options.files;
  if (diff === undefined) {
    const mb = spawnSync('git', ['merge-base', base, 'HEAD'], { cwd, encoding: 'utf8' });
    if (mb.status !== 0) throw new Error(`sim run --touched: no merge-base with ${base}: ${(mb.stderr ?? '').trim()}`);
    const out = spawnSync('git', ['diff', '--no-color', '--unified=0', mb.stdout.trim(), '--', 'src/ux-sim/'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (out.status !== 0) throw new Error(`sim run --touched: git diff failed: ${(out.stderr ?? '').trim()}`);
    diff = out.stdout;
    if (files === undefined) {
      const names = spawnSync('git', ['diff', '--name-only', mb.stdout.trim()], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      if (names.status !== 0) throw new Error(`sim run --touched: git diff --name-only failed: ${(names.stderr ?? '').trim()}`);
      files = names.stdout.split('\n').filter(Boolean);
    }
  }
  const index = options.index ?? simSceneIndex();
  const policy = loadSimEvidencePolicy();
  const own = diffScenesOf(diff, index, policy);
  const desktop = desktopPrScenes(files ?? [], index);
  const scenes = desktop.length ? [...new Set([...own, ...desktop])].sort() : own;
  const byWorld: Record<string, string[]> = {};
  for (const scene of scenes) (byWorld[index.get(scene)!] ??= []).push(scene);
  return { base, byWorld, total: scenes.length, cap: policy.diffScenesMax };
}
