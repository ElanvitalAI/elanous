// CHILD-HARNESS-SALVAGE-PUSH (0.4.5 P0 · fleet 12-04: #40781 three times «197/0 · staged, not pushed», #42432, #42166, #42108 —
// verified changes vanished with the capsule; the salvage kept only an uncommitted.diff nobody applied).
//
// S: a capsule ends (done · blocked · budget) and its cleanup saves patches, then removes the worktree.
// C: a child that tested its change but never committed / pushed / opened the PR left the work in a patch file — no PR, no
//    landing train, nobody continues it.
// Q: at the capsule's end, how does unpushed work become something the landing train and the next worker can pick up?
// A: BEFORE cleanup, the parent commits what is left, pushes it to `capsule/<id>` and opens a DRAFT PR (the train still needs
//    its pregate · draft = never «ready» by this path). One path with DONE-NEEDS-ARTIFACT: a done without its PR becomes done
//    WITH the salvaged PR · a blocked/budget end keeps its state and names the PR to continue on. A supervisor's stop is not
//    pushed. Numbers / names: graphs/policies/worker-fleet.yaml drivers.child-harness.salvage_push.
// 세 얼굴: 관측 = the end reason «salvaged to PR N» ⊕ the PR itself · 판단 근거 = commits after the base ⊕ `git status` ⊕ the end
//          state · 수복과 인계 = a push/PR failure is named in the reason and the worktree stays for autopsy (nothing removed unsalvaged).
import { keyFilesCommitted, refuseKeyFiles, stageWork } from './commit-file-selector.js';
import { leaseLostNow } from './body-lease.js';
import { readCapsulePolicyBlock } from './capsule-policy-block.js';
import type { ChildHarnessContinueResult } from './child-harness-continue.js';

export interface SalvagePushPolicy {
  readonly remote: string;
  readonly branchPrefix: string;
  readonly titlePrefix: string;
}

export function parseSalvagePushPolicy(raw: unknown): { policy: SalvagePushPolicy | null; errors: string[] } {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const errors: string[] = [];
  const str = (k: string): string => {
    const v = b[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    errors.push(`drivers.child-harness.salvage_push.${k}: a non-empty string is required`);
    return '';
  };
  const policy = { remote: str('remote'), branchPrefix: str('branch_prefix'), titlePrefix: str('title_prefix') };
  if (policy.branchPrefix && !/^[A-Za-z0-9._/-]+$/.test(policy.branchPrefix)) errors.push('drivers.child-harness.salvage_push.branch_prefix: letters · digits · . _ / - only');
  return errors.length > 0 ? { policy: null, errors } : { policy, errors };
}

export function loadSalvagePushPolicy(path: string): SalvagePushPolicy {
  const parsed = parseSalvagePushPolicy(readCapsulePolicyBlock(path, 'salvage_push'));
  if (!parsed.policy) throw new Error(parsed.errors.join('; '));
  return parsed.policy;
}

/** CHILD-HARNESS-TIMEOUT-SALVAGE (0.4.5 P0 · fleet 12-04: 3 capsules past goal_timeout_min were stopped and their finished work
 *  was never pushed): the stop reason the fleet batch gives a capsule past its goal timeout. A timeout is the clock, not a
 *  supervisor's judgement of the work — its leftover work is salvaged like a budget end (the caller passes stopped = false). */
export const GOAL_TIMEOUT_STOP = 'goal timeout';
export const isGoalTimeoutStop = (reason: string | null): boolean => reason !== null && reason.startsWith(GOAL_TIMEOUT_STOP);

/** Where the leftover work lives: the first of the capsule's own self-implement checkouts (`<worktree>.worktrees/*` — the graph
 *  engine commits there, not in the capsule worktree) with uncommitted changes or commits on neither the base nor the remote ·
 *  else the capsule worktree. */
export function salvageCheckout(worktree: string, checkouts: readonly string[], baseSha: string, remote: string,
  git: (cwd: string, args: readonly string[]) => string): string {
  for (const c of checkouts) {
    if (c === worktree) continue;
    try {
      if (git(c, ['status', '--porcelain']).trim()) return c;
      // SALVAGE-NO-REMOTE-HEAD: a clone without <remote>/HEAD made this rev-list throw and the checkout with the commits was
      // skipped — count against the base alone then.
      const ahead = (not: readonly string[]): number => Number(git(c, ['rev-list', '--count', 'HEAD', '--not', ...not]).trim());
      let n: number;
      try { n = ahead([baseSha, `${remote}/HEAD`]); } catch { n = ahead([baseSha]); }
      if (n > 0) return c;
    } catch { /* not a checkout any more — the next one */ }
  }
  return worktree;
}

/** Finished, and only its pull request was missing: with that pull request it is done, and the pull request says so too. */
const onlyPrMissing = (end: ChildHarnessContinueResult): boolean => end.reason.startsWith('done without artifact');

/** Pure: does this end get its leftover work pushed? Not when a supervisor stopped it · not when it is done with its PR. */
export function needsSalvagePush(end: ChildHarnessContinueResult, stopped: boolean): boolean {
  if (stopped) return false;
  if (end.state === 'done' && !onlyPrMissing(end)) return false;
  return true;
}

/** Optional pregate proof for a capsule PR: GREEN opens ready from the outset; absent/not-GREEN opens draft with a reason. */
export type SalvagePregateProof =
  | { readonly green: true; readonly status?: string; readonly host?: string }
  | { readonly green: false; readonly reason: string };

/** The git / PR operations — production: the capsule host's git ⊕ the gh door; a sim fakes them. */
export interface SalvagePushOps {
  git(args: readonly string[]): string;
  /** Open a PR from `head` into `base` (draft unless `draft: false`) — the PR URL, or throws. */
  openDraftPr(input: { readonly head: string; readonly base: string; readonly title: string; readonly body: string; readonly draft?: boolean }): string;
}

// CHILD-HARNESS-SALVAGE-PUSH-2 — a remote ref survives a failed or interrupted draft request.
export type SalvageReceipt =
  | { stage: 'autopsy'; branch: string; pushed: boolean; reason: string }
  | { stage: 'push'; branch: string; pushed: boolean }
  | { stage: 'draft'; branch: string; prUrl: string | null };

export interface SalvagePushResult {
  /** Same measured no-change receipt as the HQ ship path. */
  readonly noChange?: { readonly goal: string; readonly base: string };
  /** Git accepted the ref. Only a separate prUrl confirms a draft. */
  readonly pushed: boolean;
  readonly branch: string | null;
  readonly prUrl: string | null;
  /** The result line of a finished goal: its number and head. */
  readonly result?: string;
  /** One line for the end reason. */
  readonly line: string;
}

/** A draft has no pregate receipt or reviewed contract yet: never fabricate either. Keep its compact card parseable. */
export function salvageDraftBody(id: string, goal: string, state: ChildHarnessContinueResult['state'], branch: string, pregate?: SalvagePregateProof): string {
  const cell = goal.replace(/\s+/g, ' ').slice(0, 80);
  const ready = state === 'done' && pregate?.green === true;
  const card = {
    card: 'pr-card@1',
    goal: { id: cell },
    train: { s: ready ? 'ready' : 'draft' },
    next: ready ? 'Ready for review and landing.' : 'Continue on branch; run pregate before landing.',
  };
  const pregateLine = ready
    ? `Pregate: GREEN (${pregate.status ?? 'PASS'}${pregate.host ? ` on ${pregate.host}` : ''}) — opened ready for review.`
    : `Draft reason: ${state !== 'done' ? `capsule ended ${state}; finish the work before review.` : pregate?.green === false ? pregate.reason : 'no pregate receipt yet — run pregate before landing.'}`;
  return [
    `Capsule ${id.slice(0, 80)} ended ${state}; its ${ready ? 'verified' : state === 'done' ? 'finished' : 'unfinished'} work was preserved on \`${branch}\`.`,
    '', `Goal: ${cell}`, '', pregateLine, '', '<!-- pr-card@1 -->', '```json', JSON.stringify(card), '```',
    '', '## CONTRACT', 'No verified goal contract yet; attach the original contract before review.',
  ].join('\n');
}

/** Commits of this body. A body told to start from the newest main has main's commits after its base too: those are not its work, and
 *  neither is a merge of main that changed nothing else. Without main's own ref here nobody can tell the two apart, so it throws. */
export function ownCommits(git: (args: readonly string[]) => string, baseSha: string, commit = 'HEAD', remote = 'origin'): string {
  const main = `refs/remotes/${remote}/main`;
  const all = git(['rev-list', '--count', `${baseSha}..${commit}`]).trim();
  if (all === '0') return all;
  try { git(['rev-parse', '--verify', '-q', main]); }
  catch { throw new Error(`cannot tell this body's commits from main's: ${main} is not known here`); }
  const own = git(['rev-list', '--count', `${baseSha}..${commit}`, `^${main}`]).trim();
  if (own === '0' || git(['rev-list', '--count', '--no-merges', `${baseSha}..${commit}`, `^${main}`]).trim() !== '0') return own;
  // Only merges are left. They are work when they changed something that main and the base did not bring.
  const met = git(['merge-base', main, commit]).trim(), tree = (of: string) => git(['rev-parse', `${of}^{tree}`]).trim();
  let untouched: string;
  try { git(['merge-base', '--is-ancestor', baseSha, met]); untouched = tree(met); }
  catch { // the body started from a pull request: main merged into that head is what it would have without any work
    try { untouched = git(['merge-tree', '--write-tree', baseSha, met]).trim(); } catch { return own; }
  }
  return untouched && untouched === tree(commit) ? '0' : own;
}

/** Commit any dirty work in the salvage checkout so pregate and salvagePush see the final commit. */
export function commitSalvageWork(
  id: string,
  goal: string,
  end: ChildHarnessContinueResult,
  git: (args: readonly string[]) => string,
): string[] {
  if (!git(['status', '--porcelain']).trim()) return [];
  const state = onlyPrMissing(end) ? 'done' : end.state;
  const firstLine = goal.trim().split('\n')[0]!.slice(0, 80);
  const { leftOut, staged } = stageWork(git, goal);
  if (leftOut.length && !staged) return [...leftOut];
  git(['-c', 'user.name=elanous-capsule', '-c', 'user.email=capsule@elanous.invalid', 'commit', '-q', '--no-verify',
    '-m', `capsule ${id}: salvage of «${firstLine}»`, '-m', `The capsule ended ${state} (${end.reason.slice(0, 200)}) with this work uncommitted; the parent committed it (CHILD-HARNESS-SALVAGE-PUSH).`]);
  return [...leftOut];
}

/** Commit what is left, push it to `<prefix><id>`, open a draft PR. No change after the base → nothing pushed. */
export function salvagePush(input: {
  readonly id: string;
  readonly goal: string;
  readonly goalId?: string;
  readonly baseSha: string;
  readonly commit?: string;
  readonly end: ChildHarnessContinueResult;
  readonly policy: SalvagePushPolicy;
  readonly ops: SalvagePushOps;
  readonly pregate?: SalvagePregateProof;
  readonly record?: (receipt: SalvageReceipt) => void;
}): SalvagePushResult {
  const { ops, policy } = input;
  const branch = `${policy.branchPrefix}${input.id}`;
  let pushed = false;
  let exclusions = '';
  // 12-26: 6 bodies whose walk ended «pr ok» left drafts that said «ended blocked», so nobody checked or reviewed them.
  const state = onlyPrMissing(input.end) ? 'done' : input.end.state;
  const firstLine = input.goal.trim().split('\n')[0]!.slice(0, 80);
  try {
    if (!input.commit) {
      const left = commitSalvageWork(input.id, input.goal, input.end, ops.git);
      exclusions = left.length ? ` · excluded ${left.join('; ')}` : '';
    }
    const commit = input.commit ?? 'HEAD';
    if (input.commit) { ops.git(['merge-base', '--is-ancestor', input.baseSha, commit]); ops.git(['update-ref', `refs/heads/${branch}`, commit]); }
    const ahead = ownCommits(ops.git, input.baseSha, commit, policy.remote);
    if (ahead === '0') return { pushed: false, branch: null, prUrl: null, line: `nothing to salvage${exclusions}`,
      ...(input.goalId ? { noChange: { goal: input.goalId, base: input.baseSha } } : {}) };
    if (!/^[1-9]\d*$/.test(ahead)) throw new Error('Invalid commit count from git');
    refuseKeyFiles(keyFilesCommitted(ops.git, input.baseSha, commit, `refs/remotes/${policy.remote}/main`));
    const cell = input.goalId?.trim();
    // Proof references come from the committed patch, never from the child's completion claim.
    const proofs = cell ? ops.git(['diff', '--name-only', input.baseSha, commit, '--',
      'src/ux-sim/sim-world', 'src/ux-sim/worlds/expect']).trim().split('\n').filter(Boolean) : [];
    const lost = leaseLostNow(); if (lost) throw new Error(lost);
    ops.git(['push', '-q', policy.remote, `${commit}:refs/heads/${branch}`]);
    pushed = true;
    input.record?.({ stage: 'push', branch, pushed });
    // SALVAGE-NO-REMOTE-HEAD (12-12): a fleet clone without refs/remotes/<remote>/HEAD made symbolic-ref exit 1 AFTER the push —
    // 11 of 15 salvage failures on the ledger (msb1 5/5 on fc-202612111908-51355): the branch sat on origin with no PR. The base
    // falls back to main, as an unreadable head already did.
    let head = '';
    try { head = ops.git(['symbolic-ref', '--quiet', '--short', `refs/remotes/${policy.remote}/HEAD`]).trim(); } catch { head = ''; }
    const base = head.startsWith(`${policy.remote}/`) ? head.slice(policy.remote.length + 1) : 'main';
    const draft = state !== 'done' || input.pregate?.green !== true;
    const prUrl = ops.openDraftPr({
      head: branch, base, title: `${policy.titlePrefix} ${firstLine}${cell ? ` (${cell})` : ''}`,
      draft,
      body: salvageDraftBody(input.id, firstLine, state, branch, input.pregate)
        + (cell ? `\n\nCell: ${cell}\nProof scenes and expectations:\n${proofs.length ? proofs.map(p => `- ${p}`).join('\n') : 'Unmeasured: no proof scenes in this patch.'}` : ''),
    });
    if (!prUrl.trim()) throw new Error('Missing draft PR URL');
    input.record?.({ stage: 'draft', branch, prUrl });
    const no = /\/pull\/(\d+)/.exec(prUrl)?.[1];
    const result = cell && no && state === 'done' ? `CHILD_RESULT ${cell} pr=${no} head=${ops.git(['rev-parse', commit]).trim()}` : undefined;
    return { pushed: true, branch, prUrl, ...(result ? { result } : {}), line: `salvaged to ${prUrl} (${draft ? 'draft' : 'ready'} · ${branch})${exclusions}` };
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200);
    input.record?.({ stage: 'autopsy', branch, pushed, reason: detail });
    if (pushed) {
      input.record?.({ stage: 'draft', branch, prUrl: null });
      return { pushed, branch, prUrl: null, line: `salvage pushed to ${policy.remote}/${branch} · draft PR failed: ${detail}` };
    }
    input.record?.({ stage: 'push', branch, pushed });
    return { pushed, branch: null, prUrl: null, line: `salvage push failed: ${detail}${exclusions}` };
  }
}

/** One path with DONE-NEEDS-ARTIFACT: a done-without-artifact that was salvaged becomes done with that PR · any other end keeps
 *  its state and names the PR to continue on · a failed / empty salvage only adds its line. */
export function endAfterSalvage(end: ChildHarnessContinueResult, s: SalvagePushResult): ChildHarnessContinueResult {
  if (s.noChange) return { ...end, reply: `${end.reply}\nCAPSULE_NO_CHANGE ${s.noChange.goal} base=${s.noChange.base}` };
  if (!s.pushed || !s.prUrl) return s.line === 'nothing to salvage' ? end : { ...end, reason: `${end.reason} · ${s.line}` };
  if (onlyPrMissing(end)) {
    // The body wrote «pr=none» before its pull request existed, and the conductor reads the first such line.
    let reply = end.reply;
    if (s.result) {
      const own = new RegExp(`^CHILD_RESULT ${s.result.split(' ')[1]!.replaceAll('.', '\\.')} pr=none(?: head=\\S+)?`, 'gm');
      reply = reply.replace(own, s.result);
      if (!reply.includes(s.result)) reply += `\n${s.result}`;
    }
    return { ...end, state: 'done', reason: `${s.line} (was: ${end.reason})`, reply: `${reply}\n${s.prUrl}` };
  }
  return { ...end, reason: `${end.reason} · ${s.line} — continue there`, reply: `${end.reply}\n${s.prUrl}` };
}
