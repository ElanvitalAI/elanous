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
import { readCapsulePolicyBlock } from './capsule-policy-block.js';
import type { ChildHarnessContinueResult } from './child-harness-continue.js';

export interface RepairTargetPolicy {
  readonly focusedTestMs: number;
  readonly prReadAttempts: number;
  readonly recovery: 'partial-red';
  /** The child-harness runtime a repair capsule runs (graphs/policies/worker-fleet.yaml runtimes) — it has a `{target_branch}` slot. */
  readonly runtime: string;
  readonly remote: string;
  /** Prepended to the goal — `{pr}` · `{branch}` · `{head}` are filled. */
  readonly note: string;
  /** FLEET-BATCH-PR-REPAIR-NO-COMMIT C1: the message of the commit the capsule makes of a checkout's uncommitted repair (`{pr}` ·
   *  `{branch}` · `{head}` filled). */
  readonly commitMessage: string;
  /** TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ①: terminal stages of a run that is not done whose committed repair still goes to the PR
   *  branch (never forced) — the PR's own pregate ⊕ r2 review judge that head. Empty = a done run only (the old rule). */
  readonly pushOnTerminal: readonly string[];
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
  const raw2 = b.push_on_terminal;
  const pushOnTerminal = raw2 === undefined ? [] : Array.isArray(raw2) && raw2.every((x) => typeof x === 'string' && /^[a-z][a-z0-9-]*$/.test(x)) ? raw2 as string[]
    : (errors.push('drivers.child-harness.repair_target.push_on_terminal: a list of terminal stage names is required'), []);
  const minutes = b.focused_test_minutes;
  if (!Number.isSafeInteger(minutes) || b.recovery !== 'partial-red') errors.push('invalid repair focus or recovery policy');
  const attempts = b.pr_read_attempts;
  if (!Number.isSafeInteger(attempts) || Number(attempts) < 1 || Number(attempts) > 10) errors.push('invalid repair PR read attempts (1..10 required)');
  const policy: RepairTargetPolicy = { prReadAttempts: Number(attempts), focusedTestMs: Math.max(1, Math.min(60, Number(minutes))) * 60_000, recovery: 'partial-red', runtime: str('runtime'), remote: str('remote'), note: str('note'), commitMessage: str('commit_message'), pushOnTerminal };
  return errors.length > 0 ? { policy: null, errors } : { policy, errors };
}

export function loadRepairTargetPolicy(path: string): RepairTargetPolicy {
  const parsed = parseRepairTargetPolicy(readCapsulePolicyBlock(path, 'repair_target'));
  if (!parsed.policy) throw new Error(parsed.errors.join('; '));
  return parsed.policy;
}

/** What GitHub says about the PR — production: the gh door (`gh pr view --json headRefName,headRefOid,state,isCrossRepository`). */
export interface RepairPrHead {
  readonly base?: string;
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

// Carry the boundary with the rendered policy. The child may have a different policy checkout.
const NOTE_END = '\n<!-- /repair_target.note -->';

export function repairNote(policy: RepairTargetPolicy, t: RepairTarget): string {
  const note = policy.note.split('{pr}').join(String(t.pr)).split('{branch}').join(t.branch).split('{head}').join(t.head.slice(0, 12));
  return note + NOTE_END;
}

export function repairNoteFromGoal(goal: string): string {
  const end = goal.indexOf(NOTE_END);
  return end < 0 ? '' : goal.slice(0, end);
}

/** The commit message of a checkout's uncommitted repair (C1). */
export function repairCommitMessage(policy: RepairTargetPolicy, t: RepairTarget): string {
  return policy.commitMessage.split('{pr}').join(String(t.pr)).split('{branch}').join(t.branch).split('{head}').join(t.head.slice(0, 12));
}

/** TRAIN-MANAGER-REVIEW-FAIL-REPAIR-LEVER ① — does this run's committed repair go to the PR branch? A done run always · a run that
 *  ended at a terminal stage the policy names (`push_on_terminal` · 12-15~17: 9 of 40 repairs «stranded … terminal gate-failed» —
 *  the fix commit sat on the capsule host while the PR stayed FAILED) too: the PR's own pregate ⊕ r2 review judge the new head.
 *  A stopped / timed-out / aborted run (not named) is never pushed. Returns the red stage it pushes on · 'done' · null = not pushed. */
export function repairPushStage(end: Pick<ChildHarnessContinueResult, 'state' | 'reason'>, policy: Pick<RepairTargetPolicy, 'pushOnTerminal'>): string | null {
  if (end.state === 'done') return 'done';
  // #47545 r1 edge: the graph engine's own failed terminal only (judgeGraphRunEnd: state blocked · reason exactly «terminal <stage>
  // (failed)») — a stop («stopped: …»), a no-terminal end or any reason merely containing the words is never pushed
  if (end.state !== 'blocked') return null;
  const m = /^terminal ([a-z][a-z0-9-]*) \(failed\)$/u.exec(end.reason);
  return m && policy.pushOnTerminal.includes(m[1]!) ? m[1]! : null;
}

/** The identity of a commit the parent makes in a capsule checkout (the same one the salvage push uses). */
const CAPSULE_COMMIT_ID = ['-c', 'user.name=elanous-capsule', '-c', 'user.email=capsule@elanous.invalid'] as const;

/** Fill a repair runtime argv: `{target_branch}` = the PR branch (the self-implement base). A runtime without the slot is refused. */
export function fillRepairRuntimeArgv(argv: readonly string[], t: RepairTarget): string[] {
  if (!argv.some((a) => a.includes('{target_branch}'))) throw new Error('repair runtime: the argv has no {target_branch} slot');
  return argv.map((a) => a.split('{target_branch}').join(t.branch));
}

export interface RepairPushOps {
  /** git in a checkout (throws on a non-zero exit). */
  git(cwd: string, args: readonly string[]): string;
  /** E2: the PR's state right before the push (OPEN · MERGED · CLOSED) · null = unreadable · absent = not read (pushed as before). */
  prState?(): string | null;
}

export interface RepairPushResult {
  /** The commit this step pushed (null = nothing pushed by the capsule). */
  readonly pushed: string | null;
  /** The PR branch head on the remote after the step (null = could not read). */
  readonly remoteHead: string | null;
  /** #46595 r1 core ②: this run's repair is in the PR head — the sha this step pushed (or a capsule checkout's commit, or a commit made
   *  in this repo during the run) is the remote head or an ancestor of it. Only this makes the end done; a head someone else moved is
   *  not this repair. */
  readonly reached: boolean;
  /** C3: a checkout's commit on top of the PR head that did not reach the PR branch (its local branch keeps it) · null = none. */
  readonly stranded?: { readonly branch: string; readonly head: string } | null;
  /** #46595 r1 core ①: the repair could not be committed — it stays uncommitted in this checkout · nothing was pushed. */
  readonly uncommitted?: { readonly branch: string; readonly error: string } | null;
  readonly line: string;
}

/** After the run: push the first checkout whose HEAD descends from the PR head (and moved) back to the PR branch — only if the remote still has that exact head (an explicit lease); the ancestry check ensures the update is never non-fast-forward
 *  (a branch someone else moved meanwhile refuses the push; the refusal is named) — then read the PR branch head from the remote.
 *  `push` = false reads only (a failed run is never pushed).
 *  FLEET-BATCH-PR-REPAIR-NO-COMMIT: C1 — a checkout on the PR head holding UNCOMMITTED work (a worktree-only completion keeps the
 *  repair in its self-implement checkout) is committed there first (`commitMessage` · never pushed by itself) · C3 — a commit that
 *  did not reach the PR branch is reported «stranded <branch> <sha>», not «no commit reached» (its local branch keeps it) · E1 — a
 *  push refused because the PR head moved is named `head-moved` (no force) · E2 — a PR no longer open is never pushed. */
export function repairPushBack(input: { readonly target: RepairTarget; readonly checkouts: readonly string[]; readonly remote: string;
  /** The checkout the remote head is read from (the source repo — it outlives the run's own checkouts). */
  readonly repo: string;
  readonly push: boolean; readonly ops: RepairPushOps;
  /** Reuse the original host and branch only while the candidate is still the recovered commit. */
  readonly recoverySource?: { host: string; branch: string; head: string };
  /** C1: commit a checkout's uncommitted repair with this message · absent = commits only (the old rule). */
  readonly commitMessage?: string;
  /** #47545: the auto-repair push mark — one empty commit on top of the repair whose message carries `<trailer>: <value>` ⊕
   *  `Repair-Of: <PR head>` (land-review-hold.yaml absence_excludes_repair_push: the review door reads it) · absent = no mark. */
  readonly mark?: { readonly trailer: string; readonly value: string; readonly subject: string };
  /** Why nothing is pushed when `push` is false (named on the line) · absent = «the run did not end done». */
  readonly noPushWhy?: string }): RepairPushResult {
  const { target, ops, remote } = input;
  let pushed: string | null = null;
  let candidate: { readonly checkout: string; readonly head: string } | null = null;
  let uncommitted: { checkout: string; error: string } | null = null;
  const notes: string[] = [];
  const readRemote = (): string | null => {
    try {
      const line = ops.git(input.repo, ['ls-remote', remote, `refs/heads/${target.branch}`]).trim().split('\n')[0] ?? '';
      const sha = line.split(/\s+/)[0] ?? '';
      return /^[0-9a-f]{40}$/i.test(sha) ? sha.toLowerCase() : null;
    } catch { return null; }
  };
  const firstLine = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 160);
  const branchOf = (c: string, detached = c.split('/').at(-1)!): string => {
    let b = '';
    try { b = ops.git(c, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(); } catch { b = ''; }
    return b && b !== 'HEAD' ? b : detached;
  };
  for (const c of input.checkouts) {
    let head: string;
    try { head = ops.git(c, ['rev-parse', 'HEAD']).trim().toLowerCase(); } catch { continue; }
    if (!/^[0-9a-f]{40}$/.test(head)) continue;
    const descends = (sha: string): boolean => { try { ops.git(c, ['merge-base', '--is-ancestor', target.head, sha]); return true; } catch { return false; } };
    // C1: the repair a worktree-only completion left uncommitted on (or above) the PR head becomes a commit in its own checkout
    if (input.commitMessage && (head === target.head || descends(head))) {
      let dirty = '';
      try { dirty = ops.git(c, ['status', '--porcelain']).trim(); } catch { dirty = ''; }
      if (dirty) {
        try {
          ops.git(c, ['add', '-A']);
          ops.git(c, [...CAPSULE_COMMIT_ID, 'commit', '-q', '--no-verify', '-m', input.commitMessage]);
          head = ops.git(c, ['rev-parse', 'HEAD']).trim().toLowerCase();
        } catch (error) {
          // #46595 r1 core ①: the repair is this checkout's dirty work — an older HEAD is never pushed in its place
          uncommitted = { checkout: c, error: firstLine(error) };
          break;
        }
      }
    }
    if (head === target.head) continue;
    if (!descends(head)) { notes.push(`${head.slice(0, 12)} does not descend from the PR head`); continue; }
    candidate = { checkout: c, head };
    if (!input.push) { notes.push(input.noPushWhy ?? 'the run did not end done — not pushed'); break; }
    // E2: the PR landed / closed while the capsule ran → nothing is pushed
    const state = ops.prState ? (() => { try { return ops.prState!(); } catch { return null; } })() : 'OPEN';
    if (state !== 'OPEN') { notes.push(state ? `#${target.pr} is ${state} — not pushed` : `#${target.pr} could not be read — not pushed`); break; }
    // #47545: the head this push makes says it is an auto-repair push (the review door asks a new review of it inside the absence window)
    if (input.mark) {
      try {
        ops.git(c, [...CAPSULE_COMMIT_ID, 'commit', '-q', '--no-verify', '--allow-empty', '-m',
          `${input.mark.subject}\n\n${input.mark.trailer}: ${input.mark.value}\nRepair-Of: ${target.head}`]);
        head = ops.git(c, ['rev-parse', 'HEAD']).trim().toLowerCase();
        candidate = { checkout: c, head };
      } catch (error) { notes.push(`repair mark commit failed: ${firstLine(error)} — not pushed`); break; }
    }
    try {
      // Use the same fully qualified ref for both the update and its expected-head lease.
      const ref = `refs/heads/${target.branch}`;
      ops.git(c, ['push', '-q', remote, `${head}:${ref}`, `--force-with-lease=${ref}:${target.head}`]);
      pushed = head;
    } catch (error) {
      // E1: a non-fast-forward because the owner (or another repair) moved the PR head — named, never forced
      const now = readRemote();
      notes.push(now && now !== target.head ? `head-moved ${target.head.slice(0, 12)} → ${now.slice(0, 12)} (no force)` : `push refused: ${firstLine(error)}`);
    }
    break;
  }
  const remoteHead = readRemote();
  const moved = remoteHead !== null && remoteHead !== target.head;
  // #46595 r1/r2 core ②: done needs a sha THIS run made IN the PR head — the sha this step pushed, or the commit a capsule checkout
  // holds (pushed from it inside the run). No such sha = never done: an object present in this repo and descending from the PR head
  // proves nothing about who made it (a fetch brings an owner's commit in too).
  const contains = (sha: string): boolean => {
    if (!remoteHead) return false;
    if (remoteHead === sha) return true;
    try { ops.git(input.repo, ['merge-base', '--is-ancestor', sha, remoteHead]); return true; } catch { /* the remote head may not be fetched yet */ }
    try { ops.git(input.repo, ['fetch', '-q', remote, `refs/heads/${target.branch}`]); ops.git(input.repo, ['merge-base', '--is-ancestor', sha, remoteHead]); return true; } catch { return false; }
  };
  const mine = pushed ?? candidate?.head ?? null;
  const reached = !uncommitted && mine !== null && contains(mine);
  // An advanced tip lives on this capsule's host, even if its parent came from another worker.
  const source = input.recoverySource?.head === candidate?.head ? input.recoverySource : undefined;
  let detached = false;
  const retain = (checkout: string, head: string) => {
    const branch = branchOf(checkout, head);
    if (branch !== head) return branch;
    // Advertise detached work through the host repo even after the worktree is removed.
    detached = true;
    const name = 'repair-stranded/' + head;
    try {
      ops.git(checkout, ['branch', name, head]);
    } catch (error) {
      try {
        if (ops.git(checkout, ['rev-parse', '--verify', 'refs/heads/' + name]).trim() === head) return name;
      } catch { /* absent */ }
      notes.push('could not retain detached repair: ' + firstLine(error));
      return head;
    }
    return name;
  };
  const stranded = candidate && !reached ? source ?? { branch: retain(candidate.checkout, candidate.head), head: candidate.head } : null;
  const kept = uncommitted ? { branch: branchOf(uncommitted.checkout), error: uncommitted.error } : null;
  const tail = notes.length ? ` · ${notes.join(' · ')}` : '';
  const line = kept
    ? `repair: uncommitted repair kept in ${kept.branch} — commit failed: ${kept.error} · nothing pushed to ${target.branch}`
    : stranded
      ? `repair: stranded ${stranded.branch} ${input.recoverySource || detached ? stranded.head : stranded.head.slice(0, 12)} — not on ${target.branch}${source ? ' · source=' + source.host : ''}${tail}`
      : reached
        ? `repair pushed to ${target.branch}: ${target.head.slice(0, 12)} → ${remoteHead!.slice(0, 12)}${pushed ? '' : ' (pushed inside the run)'}`
        : moved
          ? `repair: ${target.branch} moved ${target.head.slice(0, 12)} → ${remoteHead!.slice(0, 12)} by a push this capsule did not make — not this repair${tail}`
          : remoteHead === null ? `repair: the head of ${target.branch} could not be read${tail}`
            : `repair: no commit reached ${target.branch}${tail}`;
  return { pushed, remoteHead, reached, stranded, uncommitted: kept, line };
}

/** The capsule's end after the repair step. This run's repair commit in the PR head = done, whatever the run's own terminal said (a
 *  clean worktree after a push is not «no change») · the reply ends with the CHILD_RESULT line the conductor reads. Otherwise —
 *  nothing reached, or the branch moved by a push this run did not make — never done. */
export function endAfterRepair(end: ChildHarnessContinueResult, t: RepairTarget, r: RepairPushResult, goalId: string): ChildHarnessContinueResult {
  // done only when this run's repair is in the PR head (#46595 r1 core ②) — a head someone else moved is not this repair (C3 · E1)
  if (r.reached && r.remoteHead !== null) {
    // ①: a repair pushed on a red child gate is delivered (the PR head moved) — the line says the child's gate was red
    const tests = end.repairTestsNotFinished ? 'not-finished' : end.state === 'done' ? 'gate' : 'red';
    const result = `CHILD_RESULT ${goalId} pr=${t.pr} head=${r.remoteHead!.slice(0, 12)} tests=${tests} ${r.line} (run: ${end.reason.slice(0, 120)})`;
    return { ...end, state: 'done', reason: `${r.line} (run: ${end.reason})`, reply: end.reply ? `${end.reply}\n${result}` : result };
  }
  const result = `CHILD_RESULT ${goalId} pr=none head=${t.head.slice(0, 12)} ${r.line}`;
  return { ...end, state: end.state === 'done' ? 'blocked' : end.state, reason: `${r.line} (run: ${end.reason})`, reply: end.reply ? `${end.reply}\n${result}` : result };
}
