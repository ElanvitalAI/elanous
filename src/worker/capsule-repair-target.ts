// CHILD-HARNESS-REPAIR-ON-PR-BRANCH (0.4.5 P0 · 대표 12-04 «착지도 함대로» · fleet 12-04 05:2x–05:4x: 10/10 land-repair capsules
// failed in ~5 min).
//
// S: the fleet conductor turns every stuck PR into a land-repair goal and launches it as a child-harness capsule (`eln fleet
//    batch`). A capsule branches from the default branch, its self-implement grounds the goal against that checkout, and its
//    deliverable is a NEW draft PR.
// C: a repair is the opposite shape — its target already exists. Files that live only on the PR were «ungrounded» (#40556 ·
//    #40568: «src/loop-agent-chat.ts does not exist») and the run parked; a child that repaired the PR by pushing to its branch
//    (or through `land smart-merge-graph`, which pushes from its own checkout) left its own worktree clean → «no change», no
//    CHILD_RESULT, and the conductor carded a repair that had happened.
// Q: how does a capsule repair an open PR on that PR's own branch and say what it did?
// A: a goal may name the PR it repairs (`pr` in the goals file · `repairPr` param). The capsule then (1) starts on that PR's
//    head — its worktree and the self-implement `--base` are the PR branch, so grounding sees the PR's files; (2) runs the
//    declared repair runtime (no new PR); (3) after the run pushes the child's commits back to the PR branch — never forced;
//    (4) counts the change by the PR branch itself: the remote head moved past the head it started from (whoever pushed —
//    the capsule, the child, smart-merge) = a repair, and the end carries `CHILD_RESULT <id> pr=<n> head=<new 12>`. Names
//    and words: graphs/policies/worker-fleet.yaml drivers.child-harness.repair_target.
// 세 얼굴: 관측 = the end reason «repair pushed …» ⊕ the CHILD_RESULT line ⊕ the PR branch head · 판단 근거 = the PR's head before
//          and after (ls-remote), never the capsule's own worktree · 수복과 인계 = a refused push / unmoved branch is named in the
//          reason (the conductor's autopsy reads it) and the worktree stays for autopsy.
import { existsSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import type { ChildHarnessContinueResult } from './child-harness-continue.js';

export interface RepairTargetPolicy {
  /** The child-harness runtime a repair capsule runs (graphs/policies/worker-fleet.yaml runtimes) — it has a `{target_branch}` slot. */
  readonly runtime: string;
  readonly remote: string;
  /** Prepended to the goal — `{pr}` · `{branch}` · `{head}` are filled. */
  readonly note: string;
}

export function parseRepairTargetPolicy(raw: unknown): { policy: RepairTargetPolicy | null; errors: string[] } {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const errors: string[] = [];
  const str = (k: string): string => {
    const v = b[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    errors.push(`drivers.child-harness.repair_target.${k}: a non-empty string is required`);
    return '';
  };
  const policy = { runtime: str('runtime'), remote: str('remote'), note: str('note') };
  return errors.length > 0 ? { policy: null, errors } : { policy, errors };
}

export function loadRepairTargetPolicy(path: string): RepairTargetPolicy {
  if (!existsSync(path)) throw new Error(`worker-fleet policy missing: ${path}`);
  const doc = parseYaml(readFileSync(path, 'utf8')) as { drivers?: Record<string, { repair_target?: unknown } | undefined> } | null;
  const parsed = parseRepairTargetPolicy(doc?.drivers?.['child-harness']?.repair_target);
  if (!parsed.policy) throw new Error(parsed.errors.join('; '));
  return parsed.policy;
}

/** What GitHub says about the PR — production: the gh door (`gh pr view --json headRefName,headRefOid,state,isCrossRepository`). */
export interface RepairPrHead {
  readonly branch: string;
  readonly head: string;
  readonly state: string;
  readonly crossRepository: boolean;
}

export interface RepairTarget {
  readonly pr: number;
  readonly branch: string;
  /** The PR head the capsule starts from — the change is judged against it. */
  readonly head: string;
}

const SAFE_BRANCH = /^[A-Za-z0-9._/-]+$/;

/** A PR a capsule can repair: open · same repository · a plain branch name · a full sha. Otherwise the refusal line (spawn throws it). */
export function repairTargetOf(pr: number, view: RepairPrHead | null): { target: RepairTarget } | { refused: string } {
  if (!view) return { refused: `repair target #${pr}: the PR could not be read` };
  if (view.state !== 'OPEN') return { refused: `repair target #${pr} is ${view.state} — nothing to repair` };
  if (view.crossRepository) return { refused: `repair target #${pr} is from a fork — its branch cannot be pushed from here` };
  if (!SAFE_BRANCH.test(view.branch) || view.branch.startsWith('-') || view.branch.includes('..')) return { refused: `repair target #${pr}: unsafe branch name ${JSON.stringify(view.branch)}` };
  if (!/^[0-9a-f]{40}$/i.test(view.head)) return { refused: `repair target #${pr}: head ${JSON.stringify(view.head)} is not a full sha` };
  return { target: { pr, branch: view.branch, head: view.head.toLowerCase() } };
}

export function repairNote(policy: RepairTargetPolicy, t: RepairTarget): string {
  return policy.note.split('{pr}').join(String(t.pr)).split('{branch}').join(t.branch).split('{head}').join(t.head.slice(0, 12));
}

/** Fill a repair runtime argv: `{target_branch}` = the PR branch (the self-implement base). A runtime without the slot is refused. */
export function fillRepairRuntimeArgv(argv: readonly string[], t: RepairTarget): string[] {
  if (!argv.some((a) => a.includes('{target_branch}'))) throw new Error('repair runtime: the argv has no {target_branch} slot');
  return argv.map((a) => a.split('{target_branch}').join(t.branch));
}

export interface RepairPushOps {
  /** git in a checkout (throws on a non-zero exit). */
  git(cwd: string, args: readonly string[]): string;
}

export interface RepairPushResult {
  /** The commit this step pushed (null = nothing pushed by the capsule). */
  readonly pushed: string | null;
  /** The PR branch head on the remote after the step (null = could not read). */
  readonly remoteHead: string | null;
  readonly line: string;
}

/** After the run: push the first checkout whose HEAD descends from the PR head (and moved) back to the PR branch — never forced
 *  (a branch someone else moved meanwhile refuses the push; the refusal is named) — then read the PR branch head from the remote.
 *  `push` = false reads only (a failed run is never pushed). */
export function repairPushBack(input: { readonly target: RepairTarget; readonly checkouts: readonly string[]; readonly remote: string;
  /** The checkout the remote head is read from (the source repo — it outlives the run's own checkouts). */
  readonly repo: string;
  readonly push: boolean; readonly ops: RepairPushOps }): RepairPushResult {
  const { target, ops, remote } = input;
  let pushed: string | null = null;
  const notes: string[] = [];
  if (input.push) {
    for (const c of input.checkouts) {
      let head: string;
      try { head = ops.git(c, ['rev-parse', 'HEAD']).trim().toLowerCase(); } catch { continue; }
      if (!/^[0-9a-f]{40}$/.test(head) || head === target.head) continue;
      try { ops.git(c, ['merge-base', '--is-ancestor', target.head, head]); } catch { notes.push(`${head.slice(0, 12)} does not descend from the PR head`); continue; }
      try {
        ops.git(c, ['push', '-q', remote, `${head}:refs/heads/${target.branch}`]);
        pushed = head;
      } catch (error) {
        notes.push(`push refused: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 160)}`);
      }
      break;
    }
  }
  let remoteHead: string | null = null;
  try {
    const line = ops.git(input.repo, ['ls-remote', remote, `refs/heads/${target.branch}`]).trim().split('\n')[0] ?? '';
    const sha = line.split(/\s+/)[0] ?? '';
    remoteHead = /^[0-9a-f]{40}$/i.test(sha) ? sha.toLowerCase() : null;
  } catch { remoteHead = null; }
  const moved = remoteHead !== null && remoteHead !== target.head;
  const line = moved
    ? `repair pushed to ${target.branch}: ${target.head.slice(0, 12)} → ${remoteHead!.slice(0, 12)}${pushed ? '' : ' (pushed inside the run)'}`
    : remoteHead === null ? `repair: the head of ${target.branch} could not be read${notes.length ? ` · ${notes.join(' · ')}` : ''}`
      : `repair: no commit reached ${target.branch}${notes.length ? ` · ${notes.join(' · ')}` : ''}`;
  return { pushed, remoteHead, line };
}

/** The capsule's end after the repair step. The PR branch moved = done, whatever the run's own terminal said (a clean worktree
 *  after a push is not «no change») · the reply ends with the CHILD_RESULT line the conductor reads. Not moved = never done. */
export function endAfterRepair(end: ChildHarnessContinueResult, t: RepairTarget, r: RepairPushResult, goalId: string): ChildHarnessContinueResult {
  const moved = r.remoteHead !== null && r.remoteHead !== t.head;
  if (moved) {
    const result = `CHILD_RESULT ${goalId} pr=${t.pr} head=${r.remoteHead!.slice(0, 12)} tests=gate ${r.line} (run: ${end.reason.slice(0, 120)})`;
    return { ...end, state: 'done', reason: `${r.line} (run: ${end.reason})`, reply: end.reply ? `${end.reply}\n${result}` : result };
  }
  const result = `CHILD_RESULT ${goalId} pr=none head=${t.head.slice(0, 12)} ${r.line}`;
  return { ...end, state: end.state === 'done' ? 'blocked' : end.state, reason: `${r.line} (run: ${end.reason})`, reply: end.reply ? `${end.reply}\n${result}` : result };
}
