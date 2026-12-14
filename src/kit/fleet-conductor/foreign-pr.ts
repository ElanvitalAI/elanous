// FLEET-NO-PUSH-FOREIGN-PR (0.4.13 P0 · 12-13 08:2x KST).
//
// S: the fleet conductor turns every refused PR into a LAND-REPAIR-<pr> goal, and its repair mission is told to push the
//    changed head to that PR's own branch. In the 24 h to 12-13 08:3x KST, 111 repair pushes landed on PR branches and 93 of them
//    were on PRs the fleet did not open: 69 had an [OP] title, and 35 were PRs already boarded on the train.
//    Examples: #45880 and #45885 ([OP] p0 · the owner was still working on them) moved 86e469ff4 → 9437a56d8 and gained
//    out-of-scope commits; the train answered «reboard-wait: PR-own diff changed». #45628 moved to f9e6428 without its owner
//    knowing.
// C: a push to a branch someone else owns throws away that owner's pregate receipt and review, which are bound to the head, and
//    it races the owner's own next push.
// Q: who may push to an open PR's branch?
// A: only the PR's owner. The fleet owns only the branches it opened (`own_branch`), or a branch its owner handed over with a
//    delegate label. For any other PR, the repair works on the PR head but pushes to a proposal branch, opens a draft PR on top of
//    the owner's branch and leaves one comment on the original PR. A PR that sits on hq-lane with a receipt at its current head is
//    never touched: no repair, no proposal. Every word and pattern lives in graphs/policies/fleet-conductor.yaml `foreign_pr`.
// 세 얼굴: 관측 = the conductor events `foreign-pr-refused`, `foreign-pr-proposal` and `foreign-pr-head-moved`, plus the
//          batch's `proposals` row · 판단 근거 = the PR's branch, title and labels (gh) and the hq-lane queue line for that PR ·
//          수복과 인계 = a proposal PR and a comment that the owner picks up; a pre-push hook refuses the owner's branch inside the
//          mission, and a head that moved anyway is reported by the harvest node.

/** The policy block `foreign_pr` in graphs/policies/fleet-conductor.yaml. */
export interface ForeignPrPolicy {
  /** Branches the fleet itself opened (goal PRs · salvage drafts): the fleet may push to these. */
  readonly ownBranch: RegExp;
  /** A label the owner puts on a PR to hand its branch to the fleet. */
  readonly delegateLabels: readonly string[];
  /** Capture group 1 = the owner seat named in the PR title. */
  readonly ownerTitle: RegExp;
  /** The train's queue file, relative to the instance state root. */
  readonly hqLaneQueue: string;
  /** The proposal branch name. `{pr}` and `{head}` (the first 12 characters) are filled in. */
  readonly proposalBranch: string;
  /** The mission's opening paragraph for a proposal. `{pr}`, `{branch}`, `{head}`, `{owner}` and `{proposal}` are filled in. */
  readonly proposalHand: string;
  /** Rewrites applied to the land-repair goal text for a proposal (the steps that said «push to the PR branch»). */
  readonly goalRewrite: readonly { readonly match: RegExp; readonly replace: string }[];
  /** The one comment on the original PR. `{pr}`, `{proposal_pr}`, `{proposal}`, `{owner}` and `{head}` are filled in. */
  readonly comment: string;
}

type Rec = Record<string, unknown>;

export function parseForeignPrPolicy(raw: unknown): ForeignPrPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('fleet-conductor policy: foreign_pr must be a map');
  const o = raw as Rec;
  const str = (k: string): string => {
    const v = o[k];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`fleet-conductor policy: foreign_pr.${k} must be a non-empty string`);
    return v.trim();
  };
  const re = (k: string): RegExp => {
    try { return new RegExp(str(k)); } catch (e) { throw new Error(`fleet-conductor policy: foreign_pr.${k} is not a regex (${e instanceof Error ? e.message : String(e)})`); }
  };
  const labels = o.delegate_labels;
  if (!Array.isArray(labels) || labels.some(x => typeof x !== 'string' || !x.trim())) throw new Error('fleet-conductor policy: foreign_pr.delegate_labels must be a list of strings');
  const rewrite = o.goal_rewrite;
  if (!Array.isArray(rewrite) || !rewrite.length) throw new Error('fleet-conductor policy: foreign_pr.goal_rewrite must be a non-empty list');
  const goalRewrite = rewrite.map((x, i) => {
    const r = (x && typeof x === 'object' ? x : {}) as Rec;
    if (typeof r.match !== 'string' || typeof r.replace !== 'string') throw new Error(`fleet-conductor policy: foreign_pr.goal_rewrite[${i}] needs match and replace`);
    return { match: new RegExp(r.match), replace: r.replace };
  });
  const proposalBranch = str('proposal_branch');
  if (!proposalBranch.includes('{pr}') || !proposalBranch.includes('{head}')) throw new Error('fleet-conductor policy: foreign_pr.proposal_branch needs {pr} and {head}');
  const policy: ForeignPrPolicy = {
    ownBranch: re('own_branch'), delegateLabels: labels.map(x => String(x).trim()), ownerTitle: re('owner_title'),
    hqLaneQueue: str('hq_lane_queue'), proposalBranch, proposalHand: str('proposal_hand'), goalRewrite, comment: str('comment'),
  };
  // the proposal branch must itself be a branch the fleet owns, or the next repair of that proposal PR would be refused
  if (!policy.ownBranch.test(fillProposalBranch(policy, 1, '0'.repeat(40)))) throw new Error('fleet-conductor policy: foreign_pr.proposal_branch must match own_branch');
  return policy;
}

/** What gh says about the PR being repaired. */
export interface RepairPrFacts {
  readonly state: string;
  readonly head: string;
  readonly branch: string;
  readonly title: string;
  readonly labels: readonly string[];
}

export type PushRight =
  | { readonly right: 'push'; readonly why: string }
  | { readonly right: 'proposal'; readonly why: string; readonly owner: string; readonly branch: string; readonly head: string; readonly proposal: string }
  | { readonly right: 'refuse'; readonly why: string };

const SAFE_BRANCH = /^[A-Za-z0-9._/-]+$/;

export const fillProposalBranch = (p: ForeignPrPolicy, pr: number, head: string): string =>
  p.proposalBranch.split('{pr}').join(String(pr)).split('{head}').join(head.slice(0, 12).toLowerCase());

/** The head the hq-lane queue holds a receipt for, for this PR (`<pr>|… head=<sha> receipt=…`) · null = not on the lane. */
export function hqLaneHead(queueText: string, pr: number): string | null {
  for (const line of queueText.split('\n')) {
    const bar = line.indexOf('|');
    if (bar < 0 || line.slice(0, bar).trim() !== String(pr)) continue;
    const head = /\bhead=([0-9a-f]{7,40})\b/i.exec(line)?.[1];
    if (head && /\breceipt=\S+/.test(line)) return head.toLowerCase();
  }
  return null;
}

/** May the fleet push to this PR's branch?
 *  - refuse: the PR is on hq-lane with a receipt at its current head. The owner's receipt is never invalidated (no push, no proposal).
 *  - push: the fleet opened the branch (`own_branch`), or the owner delegated it with a label.
 *  - proposal: anything else. The fleet pushes to its own proposal branch and comments on the PR.
 *  A PR that cannot be read is refused: an unknown owner is never pushed to. */
export function repairPushRight(pr: number, facts: RepairPrFacts | null, laneHead: string | null, p: ForeignPrPolicy): PushRight {
  if (!facts) return { right: 'refuse', why: `#${pr} could not be read — an unknown owner is never pushed to` };
  if (facts.state !== 'OPEN') return { right: 'refuse', why: `#${pr} is ${facts.state}` };
  const head = facts.head.toLowerCase();
  if (laneHead && head.startsWith(laneHead)) return { right: 'refuse', why: `#${pr} is on hq-lane with a receipt at its head ${laneHead.slice(0, 12)} — the owner's lane, never pushed` };
  if (!SAFE_BRANCH.test(facts.branch) || facts.branch.startsWith('-') || facts.branch.includes('..')) return { right: 'refuse', why: `#${pr}: unsafe branch name ${JSON.stringify(facts.branch)}` };
  if (p.ownBranch.test(facts.branch)) return { right: 'push', why: `${facts.branch} is a fleet branch` };
  const delegated = facts.labels.find(l => p.delegateLabels.includes(l));
  if (delegated) return { right: 'push', why: `${delegated} on #${pr}` };
  const owner = p.ownerTitle.exec(facts.title)?.[1] ?? facts.branch.split('/')[0] ?? 'owner';
  return { right: 'proposal', why: `#${pr} belongs to ${owner} (${facts.branch})`, owner, branch: facts.branch, head, proposal: fillProposalBranch(p, pr, head) };
}

const fill = (text: string, vars: Record<string, string>): string =>
  Object.entries(vars).reduce((t, [k, v]) => t.split(`{${k}}`).join(v), text);

/** The mission's goal text for a proposal: the proposal opening and the land-repair steps rewritten away from the PR branch. */
export function proposalGoalText(goal: string, pr: number, r: Extract<PushRight, { right: 'proposal' }>, p: ForeignPrPolicy): string {
  const hand = fill(p.proposalHand, { pr: String(pr), branch: r.branch, head: r.head.slice(0, 12), owner: r.owner, proposal: r.proposal });
  return `${hand}\n\n${p.goalRewrite.reduce((g, x) => g.replace(x.match, x.replace), goal)}`;
}

export function proposalComment(p: ForeignPrPolicy, v: { pr: number; proposalPr: number; proposal: string; owner: string; head: string }): string {
  return fill(p.comment, { pr: String(v.pr), proposal_pr: String(v.proposalPr), proposal: v.proposal, owner: v.owner, head: v.head.slice(0, 12) });
}

/** A git pre-push hook that refuses one remote ref: the owner's branch. The mission runs with core.hooksPath set to it, so a push
 *  to that branch fails no matter which command made it (`git push` · `land smart-merge-graph`). */
export function prePushHook(branch: string, pr: number, owner: string, proposal: string): string {
  if (!SAFE_BRANCH.test(branch) || !SAFE_BRANCH.test(proposal) || !/^[A-Za-z0-9._/-]+$/.test(owner)) throw new Error('pre-push hook: unsafe branch or owner');
  return [
    '#!/bin/sh',
    `# FLEET-NO-PUSH-FOREIGN-PR: this mission works on PR #${pr}, which ${owner} owns. Its branch is never pushed from here.`,
    `deny='refs/heads/${branch}'`,
    'while read -r lref lsha rref rsha; do',
    '  if [ "$rref" = "$deny" ]; then',
    `    echo "FLEET-NO-PUSH-FOREIGN-PR: push to ${branch} refused — ${owner} owns PR #${pr}. Push to ${proposal} and open a draft PR on ${branch}." >&2`,
    '    exit 1',
    '  fi',
    'done',
    'exit 0',
    '',
  ].join('\n');
}
