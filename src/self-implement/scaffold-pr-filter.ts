// FLEET-SCAFFOLD-PR-FILTER (P1 · owner TC · 12-10) — a fleet capsule whose «scene backfill» is still the `eln sim new` scaffold
// (run() returns ok:false «scene not implemented») must not reach a harvester as a PR. 12-10 night: 9 capsule drafts → 3 usable,
// because every stop with work opens a draft (#44840) and half of the agy scene batches only scaffolded.
//
// Three faces:
//   observe — the run's changed files (committed ⊕ uncommitted ⊕ untracked vs the base merge-base) and, per changed scene module,
//             whether it still carries the scaffold marker.
//   judge   — none (no scaffold) → the PR as asked · partial (scaffold ⊕ real work) → draft ⊕ `scaffold-partial` label ·
//             only (nothing but scaffold scenes and their expect/pack/release ceremony) → no PR.
//   heal    — scaffold-only keeps the work on a salvage branch and records a «scaffold» stop row (counts as a failed attempt).
// The terminal `capsule-done` label tells harvesters the capsule finished — they leave unlabelled PRs alone (a still-running capsule
// re-drafts on its next push).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const SCAFFOLD_MARKER = 'scene not implemented';
export const SCAFFOLD_PARTIAL_LABEL = 'scaffold-partial';
export const CAPSULE_DONE_LABEL = 'capsule-done';
/** The first word of the scaffold-only error/progress line — the conductor reads it from the envelope summary. */
export const SCAFFOLD_ONLY_TOKEN = 'scaffold-only';

/** A scene module (not its test) under the sim world. */
const SCENE_MODULE = /^src\/ux-sim\/sim-world\/.+(?<!\.test)\.ts$/;
/** Files a scaffold brings along that are not work by themselves. */
const CEREMONY = [/^src\/ux-sim\/worlds\/(?:expect|packs)\//, /^docs\/goals\//, /^release\//];

export type ScaffoldVerdict = 'none' | 'partial' | 'only';
export interface ScaffoldCheck {
  readonly verdict: ScaffoldVerdict;
  readonly scaffoldScenes: readonly string[];
  readonly realFiles: readonly string[];
}

/** A scene module whose run() is still the generated scaffold (or returns the scaffold reason). */
export function isScaffoldScene(text: string): boolean {
  return text.includes(SCAFFOLD_MARKER);
}

/** Pure judge over the changed paths and a reader of their current text. */
export function classifyScaffold(changed: readonly string[], read: (path: string) => string | null): ScaffoldCheck {
  const scaffoldScenes: string[] = [];
  const realFiles: string[] = [];
  for (const path of [...new Set(changed)].sort()) {
    if (SCENE_MODULE.test(path)) {
      const text = read(path);
      if (text !== null && isScaffoldScene(text)) { scaffoldScenes.push(path); continue; }
    }
    if (CEREMONY.some((re) => re.test(path))) continue;
    realFiles.push(path);
  }
  const verdict: ScaffoldVerdict = scaffoldScenes.length === 0 ? 'none' : realFiles.length === 0 ? 'only' : 'partial';
  return { verdict, scaffoldScenes, realFiles };
}

export type GitRun = (cwd: string, args: readonly string[]) => { status: number | null; stdout: string };

/** The worktree's changed paths against the merge-base with the base branch — committed, uncommitted and untracked
 *  (the default openPr seam commits only when it opens the PR). null = unmeasured (never a false «no scaffold» verdict below). */
export function changedPathsInWorktree(cwd: string, base: string | undefined, git: GitRun): string[] | null {
  const ref = !base ? 'origin/main' : base.includes('/') ? base : `origin/${base}`;
  const mb = git(cwd, ['merge-base', 'HEAD', ref]);
  if (mb.status !== 0 || !mb.stdout.trim()) return null;
  const diff = git(cwd, ['diff', '--name-only', mb.stdout.trim()]);
  const untracked = git(cwd, ['ls-files', '--others', '--exclude-standard']);
  if (diff.status !== 0 || untracked.status !== 0) return null;
  return [...diff.stdout.split('\n'), ...untracked.stdout.split('\n')].map((x) => x.trim()).filter(Boolean);
}

export function checkWorktreeScaffold(cwd: string, base: string | undefined, git: GitRun): ScaffoldCheck | null {
  const changed = changedPathsInWorktree(cwd, base, git);
  if (changed === null) return null;
  return classifyScaffold(changed, (path) => { try { return readFileSync(join(cwd, path), 'utf8'); } catch { return null; } });
}

export type OpenPrArgs = { title: string; body: string; head: string; base?: string; draft?: boolean; labels?: string[]; cwd: string; runId?: string };

export type ScaffoldPrDecision =
  | { readonly action: 'open'; readonly args: OpenPrArgs; readonly check: ScaffoldCheck | null }
  | { readonly action: 'salvage'; readonly check: ScaffoldCheck; readonly cause: string };

/** What the capsule does with its PR. partial → forced draft ⊕ label ⊕ one body line naming the scaffold scenes. */
export function decideScaffoldPr(args: OpenPrArgs, check: ScaffoldCheck | null): ScaffoldPrDecision {
  if (!check || check.verdict === 'none') return { action: 'open', args, check };
  const names = check.scaffoldScenes.map((p) => p.split('/').at(-1)).join(', ');
  if (check.verdict === 'only') {
    return { action: 'salvage', check, cause: `${SCAFFOLD_ONLY_TOKEN}: ${check.scaffoldScenes.length} scene(s) still «${SCAFFOLD_MARKER}» (${names}) · no PR` };
  }
  const labels = [...new Set([...(args.labels ?? []), SCAFFOLD_PARTIAL_LABEL])];
  const body = `${args.body}\n\n> ${SCAFFOLD_PARTIAL_LABEL}: ${check.scaffoldScenes.length} scene(s) still return «${SCAFFOLD_MARKER}» — ${names}. Draft until they run.`;
  return { action: 'open', args: { ...args, draft: true, labels, body }, check };
}

/** Fleet batch yield — usable PRs / goals. A PR whose summary says scaffold-partial is not usable; scaffold-only has no PR. */
export function batchYield(goals: ReadonlyArray<{ readonly pr: number | null | undefined; readonly summary: string }>): { goals: number; usable: number; scaffold: number; partial: number; ratio: number | null } {
  let usable = 0; let scaffold = 0; let partial = 0;
  for (const g of goals) {
    const isPartial = new RegExp(`\\b${SCAFFOLD_PARTIAL_LABEL}\\b`).test(g.summary);
    if (new RegExp(`\\b${SCAFFOLD_ONLY_TOKEN}\\b`).test(g.summary)) scaffold++;
    if (isPartial) partial++;
    if (g.pr && !isPartial) usable++;
  }
  return { goals: goals.length, usable, scaffold, partial, ratio: goals.length ? Math.round((usable / goals.length) * 1000) / 1000 : null };
}
