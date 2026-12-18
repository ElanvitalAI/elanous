// MAIN-PROTECT-LAND-STAMP (0.4.19 P1 · 대표 12-18 13:5x · plan seat-state/OP/plans/MAIN-PROTECT-1218.md) — the land train's stamp.
//
// S: 12-17 a remote hand merged #47154 into main outside the land train → main ratchet RED. Every merge on main is by the same
//    account (joosung80 · 100 of the last 100), so GitHub cannot tell the train from a hand by actor.
// C: main protection will require the commit status `elanous/land-train` (required status check · enforce_admins). Only a merge
//    whose PR head carries that status passes — so the train must write it right before its merge, and nobody else may.
// A: the one gh door decides both, from graphs/policies/gh-governor.yaml `land_train_stamp` (context · lanes):
//    · a `gh pr merge <N> --match-head-commit <sha40>` by an actor of a stamp lane → the door first POSTs
//      repos/<repo>/statuses/<sha40> state=success context=<context> (both train merge doors use this door: the land graph's
//      merge-race retry · direct-land-git · op-direct-land-v2.sh `eln gh pr merge`);
//    · a status write naming the stamp context (or a status write through --input, which the door cannot read) by any other actor
//      → refused before GitHub.
//    Server test 12-18 (test/protect-probe-1218 · PR #47878): unstamped merge 405 · direct push 409/422 · force push 422 ·
//    stamped merge OK.
//
// 세 얼굴: 관측 = the stamp line on the merge's stderr (`[land-train-stamp] ok|FAILED …`) ⊕ the governor ledger row of the status
// call / 판단 근거 = the policy's lanes (laneOf the caller's actor) / 수복과 인계 = a failed stamp never blocks the merge call itself
// (before main protection it would still land; after it GitHub refuses with «Required status check … expected» → the train's
// existing merge-failure classes) · a refused stamp write names the lanes · no policy block → no stamp, no guard (old behaviour).
import { laneOf, type GhGovernorPolicy } from './index.js';

export interface LandTrainStampPolicy { readonly context: string; readonly lanes: readonly string[] }

const SHA40 = /^[0-9a-f]{40}$/i;
const STATUSES = /statuses/i;

/** The values (any short/long form) of one gh option. Pure. */
function optionValues(args: readonly string[], short: string | null, long: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === long || (short && a === short)) { if (args[i + 1] !== undefined) out.push(args[++i]!); continue; }
    if (a.startsWith(`${long}=`)) { out.push(a.slice(long.length + 1)); continue; }
    if (short && a.startsWith(short) && a.length > short.length && !a.startsWith('--')) out.push(a.slice(short.length).replace(/^=/, ''));
  }
  return out;
}

/** `gh pr merge` options that take a value (the PR positional is the first argument none of them consumes). */
const MERGE_VALUE_OPTS = new Set(['-R', '--repo', '--match-head-commit', '-t', '--subject', '-b', '--body', '-F', '--body-file', '-A', '--author-email']);

/** `gh pr merge … <N> … --match-head-commit <sha40>` (options in any order and form) → { pr, head, repo } · else null. Pure. */
export function landTrainMergeTarget(args: readonly string[]): { pr: string; head: string; repo: string | null } | null {
  if (args[0] !== 'pr' || args[1] !== 'merge') return null;
  const rest = args.slice(2);
  const heads = optionValues(rest, null, '--match-head-commit');
  const head = heads[heads.length - 1];
  let pr: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (MERGE_VALUE_OPTS.has(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    pr = a; break;
  }
  if (!head || !SHA40.test(head) || !pr) return null;
  const repos = optionValues(rest, '-R', '--repo');
  return { pr, head: head.toLowerCase(), repo: repos[repos.length - 1] ?? null };
}

/** The gh argv of the stamp for one train merge. `{owner}/{repo}` = gh's own placeholder (the cwd's repository). Pure. */
export function landTrainStampArgs(p: LandTrainStampPolicy, t: { pr: string; head: string; repo: string | null }): string[] {
  const repo = t.repo && /^[^/\s]+\/[^/\s]+$/.test(t.repo) ? t.repo : '{owner}/{repo}';
  const pr = /^\d+$/.test(t.pr.replace(/^#/, '')) ? `PR #${t.pr.replace(/^#/, '')}` : 'PR';
  return ['api', '-X', 'POST', `repos/${repo}/statuses/${t.head}`, '-f', 'state=success', '-f', `context=${p.context}`,
    '-f', `description=land train · ${pr}`];
}

/** r1b (2 rounds of parser bypasses · 목자27): no endpoint/field parser — fail-closed. Any `gh api` call with `statuses` in any argv
 *  token (any case) — or any `%` at all (r1c · OP: no decoding, a percent-escape is refused outright) — counts as a possible stamp
 *  write, whatever its method, fields, dot-segments or body form.
 *  Only the land train may make such a call; hands read a head's state through `commits/<sha>/status` or `pr checks`. Pure. */
export function isLandTrainStampWrite(_p: LandTrainStampPolicy, args: readonly string[]): boolean {
  return args[0] === 'api' && args.slice(1).some(a => STATUSES.test(a) || a.includes('%'));
}

/** Is this actor one of the land train's (a lane named in the stamp policy)? Pure. */
export function isLandTrainActor(policy: GhGovernorPolicy, actor: string): boolean {
  const lane = laneOf(policy, actor);
  return !!lane && !!policy.landTrainStamp?.lanes.includes(lane.name);
}

export type LandTrainStampDecision =
  | { readonly kind: 'pass' }
  | { readonly kind: 'refuse'; readonly message: string }
  | { readonly kind: 'stamp'; readonly args: string[]; readonly head: string; readonly pr: string };

/** The door's decision for one gh argv by one actor. Pure. */
export function landTrainStampDecision(policy: GhGovernorPolicy | null | undefined, actor: string, args: readonly string[]): LandTrainStampDecision {
  const p = policy?.landTrainStamp;
  if (!policy || !p) return { kind: 'pass' };
  const train = isLandTrainActor(policy, actor);
  if (isLandTrainStampWrite(p, args)) {
    return train ? { kind: 'pass' } : { kind: 'refuse', message: `[land-train-stamp] refused: only the land train (lanes ${p.lanes.join(' · ')}) calls a commit-statuses endpoint (the «${p.context}» stamp) · actor=${actor} · main merges go through the land train (eln land …)` };
  }
  const t = landTrainMergeTarget(args);
  if (t && train) return { kind: 'stamp', args: landTrainStampArgs(p, t), head: t.head, pr: t.pr };
  return { kind: 'pass' };
}

/** The one stderr line of a stamp attempt. */
export function landTrainStampLine(d: { head: string; pr: string }, ok: boolean, detail = ''): string {
  return `[land-train-stamp] ${ok ? 'ok' : 'FAILED'} PR #${d.pr} head ${d.head.slice(0, 12)}${detail ? ` · ${detail.replace(/\s+/g, ' ').slice(0, 200)}` : ''}\n`;
}
