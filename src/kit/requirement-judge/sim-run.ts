// SIM-RECEIPT-CARRY — the judge-butler's own scene run (SUPERVISORS-EXECUTE-NOT-PROPOSE), as one kit function over its doors so
// the live port (src/judge-butler/live.ts) and the sim world run the same decision.
//
// S: the butler ran the named scenes itself once per retry window — and every run ended «this tree does not contain
//    <head12>» (11-28 09:54Z · #40705 · #40707 on build add0b3a that had both): the test was `merge-base --is-ancestor head
//    HEAD` in the installed tree, which has no .git, and a squash landing never makes the PR head an ancestor anyway.
//    Two named scenes of one seed also shared one run id («<pr>-<head12>-s<seed>») — the second run was «already exists».
// C: the build commit is known (git HEAD, else versions/<dir>/install.json commit · fed-observe installedBuildSha) and the
//    HQ repo holds both the PR head and main; «the build carries the PR» is the carry rule's question (src/kit/smart-merge/delta.ts
//    landedIn: ancestor, or the «(#pr)» squash whose own lines equal the PR-own change).
// A: runNamedScene asks landedIn on the HQ repo for the build commit, then runs judging.yaml sim_evidence.request.scene for
//    every seed (run ids <pr>-<head12>-s<seed>-<scene>) — a seed whose summary is already there is kept, not re-run.
import { join } from 'node:path';
import type { GitRun } from '../../git-fs/smart-run.js';
import { landedIn } from '../smart-merge/delta.js';
import type { SimEvidencePolicy } from './sim-evidence.js';

export interface SimSceneRunDeps {
  readonly policy: SimEvidencePolicy;
  /** The HQ repo (PR heads ⊕ main ⊕ the build commit). */
  readonly git: GitRun;
  /** The commit this code was built from — null = unknown (no run: a sim of unknown code is no receipt). */
  readonly buildSha: string | null;
  /** The test universe the runs write into (…/.elanous-test · judging.yaml sim_evidence.roots[0]). */
  readonly runRoot: string;
  readonly exists: (path: string) => boolean;
  /** One `<cli> --test=<runRoot> sim world run …` (argv without the cli word) — its rc and tail. */
  readonly run: (argv: readonly string[]) => { rc: number; out: string };
  /** Fetch the PR head when the repo lacks it (`git fetch origin pull/<pr>/head`). */
  readonly fetchHead?: (pr: number) => void;
  /** JUDGE-SCENE-RERUN-ON-BUILD: a file's text (null = unreadable) · move a run dir aside · write a file. All three present →
   *  a kept seed must have passed, or have been run on this very build; absent → every existing seed is kept (as before). */
  readonly read?: (path: string) => string | null;
  readonly moveAside?: (from: string, to: string) => void;
  readonly write?: (path: string, text: string) => void;
}

/** The build a butler run was made on — a sidecar next to summary.json (the installed tree has no git: summary.mainSha is null). */
export const RUN_BUILD_FILE = 'butler-build';

/** Did this run's summary pass `scene` (≥ 1 record · every record a pass verdict)? */
export function summaryPassed(text: string | null, scene: string, passVerdicts: readonly string[]): boolean {
  if (!text) return false;
  try {
    const recs = ((JSON.parse(text) as { scenarios?: Array<{ scenario?: string; verdict?: string }> }).scenarios ?? []).filter(r => r.scenario === scene);
    return recs.length > 0 && recs.every(r => passVerdicts.includes(String(r.verdict)));
  } catch { return false; }
}

/** The argv of every seed's run (policy.request.scene filled) — the run id is the value after `--run-id`. */
export function sceneRunArgv(policy: SimEvidencePolicy, world: string, scene: string, pr: number, head: string): string[][] {
  return Array.from({ length: policy.minSeeds }, (_, n) => policy.request.scene.replaceAll('{world}', world).replaceAll('{scene}', scene).replaceAll('{pr}', String(pr))
    .replaceAll('{head12}', head.slice(0, 12)).replaceAll('{seed}', String(n + 1)).split(/\s+/u).filter(Boolean));
}

/** JUDGE-BUTLER-SELF-RUN-FIX (11-29): the bare `--test` resolves its root from the child's cwd («<git tree>/.elanous-test») —
 *  the butler's child ran with cwd = dirname(runRoot) = ~ (no git tree above) and refused «[--test] 격리 루트를 정할 수 없습니다»
 *  rc 1 on every run since 11-28 11:56Z. The run is given its root explicitly: `--test=<runRoot>` (src/cli/test-flag.ts — the
 *  `=` form names the isolated root itself), so the summary lands at <runRoot>/sim-world/<runId> wherever the child starts. */
export const explicitTestRootArgv = (argv: readonly string[], runRoot: string): string[] => argv.map((a, i) => (i === 1 && a === '--test' ? `--test=${runRoot}` : a));

export function runNamedScene(deps: SimSceneRunDeps, world: string, scene: string, pr: number, head: string): { rc: number; out: string } {
  const runs = sceneRunArgv(deps.policy, world, scene, pr, head);
  if (runs.some(a => a[1] !== '--test')) return { rc: -1, out: 'sim_evidence.request.scene must be «<cli> --test sim world run …» (a test-universe run)' };
  if (!deps.buildSha) return { rc: -1, out: 'build commit unknown (no git HEAD · no install.json commit) — the scene run waits for a known build' };
  if (deps.git(['cat-file', '-e', `${head}^{commit}`]).status !== 0) deps.fetchHead?.(pr);
  const carried = landedIn(deps.git, pr, head, deps.buildSha);
  if (!carried.ok) return { rc: -1, out: `build ${deps.buildSha.slice(0, 12)} does not carry #${pr}@${head.slice(0, 12)} (${carried.reason}) — the scene run waits for a build that does (rail)` };
  if (!/(^|\/)\.elanous-test$/u.test(deps.runRoot)) return { rc: -1, out: `sim_evidence.roots[0] ${deps.runRoot} is not a --test universe root (…/.elanous-test)` };
  const outs: string[] = [];
  const build12 = deps.buildSha.slice(0, 12);
  const safeRead = (path: string): string | null => {
    if (!deps.read) return null;
    try { return deps.read(path); } catch { return null; }
  };
  for (const [n, argv] of runs.entries()) {
    const runId = argv.includes('--run-id') ? argv[argv.indexOf('--run-id') + 1] : undefined;
    const runDir = runId ? join(deps.runRoot, 'sim-world', runId) : null;
    if (runDir && deps.exists(join(runDir, 'summary.json'))) {
      // JUDGE-SCENE-RERUN-ON-BUILD (11-30 · STAGE-SLOTS · C5 · KIT-KNOWHOW «s1..s5 kept» on the build that carries the fix #40891):
      // a failed seed from an older build is no verdict on this one — set it aside (sim-world-superseded/, out of every reader's
      // sight) and run it again; a passed seed, or one already run on this build, is kept.
      const rerun = deps.read && deps.moveAside && deps.write &&
        !summaryPassed(safeRead(join(runDir, 'summary.json')), scene, deps.policy.passVerdicts) && safeRead(join(runDir, RUN_BUILD_FILE))?.trim() !== build12;
      if (!rerun) { outs.push(`s${n + 1} kept`); continue; }
      try {
        deps.moveAside!(runDir, join(deps.runRoot, 'sim-world-superseded', `${runId}@${(safeRead(join(runDir, RUN_BUILD_FILE)) ?? '').trim() || 'unknown'}`));
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        outs.push(`s${n + 1} stale-move failed`);
        return { rc: 1, out: `${outs.join(' · ')} — ${msg.slice(0, 200)}` };
      }
      outs.push(`s${n + 1} stale→`);
    }
    const r = deps.run(explicitTestRootArgv(argv, deps.runRoot).slice(1));
    if (r.rc !== 0) {
      outs.push(`s${n + 1} rc ${r.rc}`);
      return { rc: r.rc, out: `${outs.join(' · ')} — ${r.out.trim().slice(-200)}` };
    }
    // JUDGE-SCENE-FAIL-CLOSED-FU: fail closed when a real run root lacks summary.json or fails to write its build sidecar.
    if (runDir && deps.write && !deps.exists(join(runDir, 'summary.json'))) {
      outs.push(`s${n + 1} receipt missing`);
      return { rc: 1, out: `${outs.join(' · ')} — summary.json not written at ${join(runDir, 'summary.json')}` };
    }
    if (runDir && deps.write && deps.exists(join(runDir, 'summary.json'))) {
      try {
        deps.write(join(runDir, RUN_BUILD_FILE), build12);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        outs.push(`s${n + 1} receipt write failed`);
        return { rc: 1, out: `${outs.join(' · ')} — ${RUN_BUILD_FILE}: ${msg.slice(0, 200)}` };
      }
    }
    outs.push(`s${n + 1} rc ${r.rc}`);
  }
  return { rc: 0, out: `${outs.join(' · ')} (build ${deps.buildSha.slice(0, 12)} carries #${pr} via ${carried.via})` };
}

/** SIM-RETRY-PER-BUILD: the state key of a cell's self-run retry window («e4» · «sim-run») on this build — a new build opens a
 *  new window (a run that failed on the old build is no reason to wait on the new one). */
export const selfRunKey = (kind: 'e4' | 'sim-run' | 'pregate-light', cell: string, build?: string | null): string => (build ? `${kind}:${cell}@${build.slice(0, 12)}` : `${kind}:${cell}`);

/** JUDGE-LANDED-RED-REMEASURE: the re-ask token of a landed head's receipt that holds a failure, or that named tests and holds no answer
 *  (12-23: 47 cells stood on receipts whose check died on a missing file before a test ran) · undefined = nothing to measure again (passed · this receipt was already answered · the head used its `max` re-runs). `sent` keys: `remeasure:<pr:head12>:<receipt>`. */
export function remeasureToken(receipt: { readonly dir?: string; readonly focusedFiles?: number; readonly focused?: { readonly fail?: number; readonly exit?: number } | null } | null, prHead: string,
  sent: Readonly<Record<string, string>>, max: number): string | undefined {
  const f = receipt?.focused, token = receipt?.dir?.split('/').pop();
  if (!token || !(f ? (f.fail ?? 0) > 0 || (f.exit ?? 0) !== 0 : (receipt?.focusedFiles ?? 0) > 0)) return undefined;
  const prefix = `remeasure:${prHead}:`, asked = Object.keys(sent).filter(k => k.startsWith(prefix));
  return asked.length >= max || asked.includes(prefix + token) ? undefined : token;
}
