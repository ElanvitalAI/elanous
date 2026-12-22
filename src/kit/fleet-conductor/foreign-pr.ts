import { clampOpsNumber } from '../ops-values/reader.js';
import type { ProposalPr, EndedParent } from './proposal-snapshot.js';
import type { PregateRow } from './pregate-ledger.js';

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
// A: only the PR's owner during repair. After harvest, sweepProposals can fast-forward a verified draft under the idle policy.
//    The fleet owns only the branches it opened (`own_branch`), or a branch its owner handed over with a
//    delegate label. For any other PR, the repair merges the PR head into main, pushes to a proposal branch, opens a draft PR against
//    main and leaves one comment on the original PR. A PR that sits on hq-lane with a receipt at its current head is
//    never touched: no repair, no proposal. Every word and pattern lives in graphs/policies/fleet-conductor.yaml `foreign_pr`.
// 세 얼굴: 관측 = the conductor events `foreign-pr-refused`, `foreign-pr-proposal` and `foreign-pr-head-moved`, plus the
//          batch's `proposals` row · 판단 근거 = the PR's branch, title and labels (gh) and the hq-lane queue line for that PR ·
//          수복과 인계 = a proposal PR and a comment that the owner picks up; a pre-push hook refuses the owner's branch inside the
//          mission, and a head that moved anyway is reported by the harvest node.

/** The policy block `foreign_pr` in graphs/policies/fleet-conductor.yaml. */
export interface ForeignPrPolicy {
  readonly fileCap: number;
  readonly idleMin: number;
  readonly autoAcceptOwners: readonly string[];
  readonly sweepLimit: number;
  readonly openScanLimit: number;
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
  const positive = (key: string): number => {
    const n = o[key];
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) throw new Error(`foreign_pr.${key} must be a positive integer`);
    return n;
  };
  const owners = o.auto_accept_owners;
  if (!Array.isArray(owners) || owners.some(x => typeof x !== 'string' || !x.trim())) throw new Error('invalid foreign_pr.auto_accept_owners');
  const policy: ForeignPrPolicy = {
    fileCap: clampOpsNumber('fleet-conductor.yaml#foreign_pr.file_cap', positive('file_cap')),
    idleMin: positive('idle_min'), autoAcceptOwners: owners.map(x => x.trim()),
    sweepLimit: positive('sweep_limit'), openScanLimit: positive('open_scan_limit'),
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
    `    echo "FLEET-NO-PUSH-FOREIGN-PR: push to ${branch} refused — ${owner} owns PR #${pr}. Push to ${proposal} and open a draft PR on main." >&2`,
    '    exit 1',
    '  fi',
    'done',
    'exit 0',
    '',
  ].join('\n');
}

export interface OpenProposal {
  number: number; headRefName: string; baseRefName: string; headRefOid: string;
  isDraft: boolean; isCrossRepository: boolean; createdAt: string;
}
export interface ProposalSweepPorts extends ProposalPorts {
  /** `branch` · `title` · `labels` = FLEET-NO-PUSH-FOREIGN-PR: who owns the PR (a view without them is never pushed to) */
  /** why the last prView could not read GitHub (null = it could, or no fault is known) */
  prViewFault?(): string | null;
  prView(pr: number, timeoutMs?: number): { state: string; isDraft: boolean; head: string; changedFiles?: number; createdAt?: string; branch?: string; base?: string; title?: string; body?: string; updatedAt?: string; isCrossRepository?: boolean; labels?: readonly string[] } | null;
  /** FLEET-NO-PUSH-FOREIGN-PR: the train's hq-lane queue text (policy foreign_pr.hq_lane_queue) · null = unreadable · absent = no lane */
  hqLaneText?(): string | null;
  /** FLEET-NO-PUSH-FOREIGN-PR: one comment on a PR (the proposal note on the owner's PR) · true = posted */
  prComment?(pr: number, body: string): boolean;
}
export interface ProposalPorts {
  alertOversize?(pr: number, head: string, message: string): boolean;
  proposalSnapshot?(): readonly ProposalPr[] | null;
  endedParents?(ids: readonly number[]): Map<number, EndedParent>;
  retargetProposal?(pr: number, base: string): boolean;
  closeProposal?(pr: number): boolean;
  proposalGit?(args: string[], expectedParent?: string): { status: number | null; stdout: string; stderr?: string };
  sealedGreen?(pr: number, head: string): boolean;
  ownerBusy?(seat: string, branch: string): boolean | null;
  prepareActivity?(): Promise<void>;
  deltaReview?(pr: number, head: string, since?: string): boolean;
}
export interface ProposalOutcome {
  pr: number; head: string; since?: string; why: string; checkedAt: string;
  proposalHead?: string; refusedRef?: string; recheckHead?: string; pushedFrom?: string; adopted?: boolean; reviewRequested?: boolean; commented?: boolean; closed?: boolean; stale?: boolean; landed?: boolean; ownerClosed?: boolean;
}
export interface ProposalSweep {
  rows: Record<string, ProposalOutcome>;
  counts?: { adopted: number; 'landed-after-adopt': number; 'closed-stale': number; open: number; oldestOpenMin: number };
}

interface SweepDeps {
  now: Date;
  ports: ProposalSweepPorts;
  policy: { foreignPr: ForeignPrPolicy; ship: { remote: string; base: string } };
}

interface SweepLedger {
  proposalSweep?: ProposalSweep;
  batches: Record<string, { state: string; adopted?: { branch: string; seat: string }; repairHeads?: Record<string, string> }>;
  pregates: Record<string, PregateRow>;
}

/** Discover pre-upgrade drafts too. Persist successful pushes before any fallible follow-up.
 * Revisit unfinished handoffs and count the owner's merge once, even after the draft disappears. */
export function sweepProposals(d: SweepDeps, ledger: SweepLedger, save: () => void, log: (row: Rec) => void): void {
  const { ports, now } = d;
  if (!ports.proposalSnapshot) return;
  const p = d.policy.foreignPr;
  let list: readonly ProposalPr[] | null;
  try { list = ports.proposalSnapshot(); } catch { list = null; }
  if (!list) {
    if (ledger.proposalSweep) delete ledger.proposalSweep.counts;
    log({ kind: 'proposal-list-unread' });
    return;
  }
  const sweep = (ledger.proposalSweep ??= { rows: {} } as ProposalSweep);
  const rows = sweep.rows;
  const pattern = new RegExp('^' + p.proposalBranch.replace(/[.*+?^${}|()[\]\\]/g, '\\$&')
    .replace('\\{pr\\}', '(?<pr>[1-9][0-9]*)').replace('\\{head\\}', '(?<base>[a-f0-9]{12})') + '$');
  const open = new Map<number, OpenProposal>();
  const byId = new Map(list.map(pr => [pr.number, pr]));
  for (const item of list) {
    if (item.state !== 'OPEN') continue;
    const parent = pattern.exec(item.headRefName ?? '')?.groups?.pr;
    const fleet = parent && item.isCrossRepository === false && item.title?.trim().toLowerCase() === 'fleet proposal for #' + parent;
    if (item.changedFiles !== undefined && item.changedFiles > p.fileCap) {
      const message = `WATCH: PR #${item.number} changes ${item.changedFiles} files (cap ${p.fileCap})`;
      const sent = ports.alertOversize?.(item.number, item.headRefOid, message);
      const live = fleet && ports.prView(item.number);
      const closed = !!live && live.state === 'OPEN' && live.isCrossRepository === false && live.head === item.headRefOid
        && live.branch === item.headRefName && live.title === item.title && (live.changedFiles ?? 0) > p.fileCap
        && ports.closeProposal?.(item.number) === true;
      log({ kind: 'oversized-pr', pr: item.number, message, sent, closed });
      continue;
    }
    if (item.headRefName && item.baseRefName && (item.baseRefName !== d.policy.ship.base || fleet) &&
        item.isCrossRepository === false && item.isDraft && Number.isSafeInteger(item.number) && pattern.test(item.headRefName)
        && /^[0-9a-f]{40}$/.test(item.headRefOid)) open.set(item.number, { ...item, headRefName: item.headRefName, baseRefName: item.baseRefName, isCrossRepository: false, isDraft: true, createdAt: item.createdAt ?? '' });
  }
  const at = now.toISOString();
  const pending = new Set(open.keys());
  for (const [id, row] of Object.entries(rows)) {
    if (row.why === 'pushing') pending.add(Number(id));
    if (row.why === 'moved-during-adopt' && !row.reviewRequested) pending.add(Number(id));
    if (row.adopted && ((!row.landed && !row.ownerClosed) || !row.reviewRequested)) pending.add(Number(id));
  }
  const queue = [...pending].sort((a, b) => (rows[a]?.checkedAt ?? '').localeCompare(rows[b]?.checkedAt ?? ''));
  const page = queue.slice(0, Math.min(p.sweepLimit, p.openScanLimit));
  const parentOf = (id: number) => Number(pattern.exec(open.get(id)?.headRefName ?? '')?.groups?.pr ?? rows[id]?.pr);
  const missing = [...new Set(page.map(parentOf).filter(n => Number.isSafeInteger(n) && n > 0 && !byId.has(n)))];
  let ended: Map<number, EndedParent> | undefined;
  try { if (missing.length) ended = ports.endedParents?.(missing); }
  catch { log({ kind: 'proposal-parents-unread' }); }
  for (const id of page) {
    const item = open.get(id);
    const groups = item && pattern.exec(item.headRefName)!.groups!;
    const pr = parentOf(id);
    if (!Number.isSafeInteger(pr) || pr === id) continue;
    const row = rows[id] ??= { pr, head: item!.headRefOid, why: 'pending', checkedAt: at };
    row.checkedAt = at;
    const note = (why: string) => {
      row.why = why;
      log({ kind: 'proposal-outcome', proposalPr: id, ...row });
    };
    const recheckOwner = () => {
      if (row.refusedRef) {
        const current = ports.proposalGit?.(['ls-remote', '--refs', d.policy.ship.remote, row.refusedRef]);
        if (current?.status !== 0) return;
        const [oid, ref] = current.stdout.trim().split('\t');
        if (!oid || !/^[a-f0-9]{40}$/.test(oid) || ref !== row.refusedRef) return;
        row.recheckHead = oid;
      }
      row.reviewRequested = ports.deltaReview?.(pr, row.recheckHead ?? row.head) === true;
    };
    const queueVerification = () => {
      // The proposal receipt cannot travel to a different PR. Keep existing board/lane
      // ownership, and never ready a foreign draft merely because verification passed.
      ledger.pregates[pr] = {
        ...(ledger.pregates[pr] ?? { cell: null, world: null, version: null }),
        pr, state: 'queued', tried: [], requeues: 0, head: null, at, verifyOnly: true,
      };
      delete ledger.pregates[pr]!.repairCell;
    };
    const finish = () => {
      if (!row.reviewRequested) row.reviewRequested = ports.deltaReview?.(pr, row.head, row.since!) === true;
      if (item && item.headRefOid !== (row.proposalHead ?? row.head)) { note('proposal-changed'); return; }
      row.closed = row.closed || !item || ports.closeProposal?.(id) === true;
      if (row.closed) open.delete(id);
      note(row.landed ? 'landed-after-adopt' : 'adopted');
    };
    try {
      // A child can exit after the remote accepted the push but before save().
      // Reconcile the intent before any second attempt, even if GitHub has
      // already removed the draft from the open set.
      if (row.why === 'pushing' && row.refusedRef) {
        const remote = ports.proposalGit?.(['ls-remote', '--refs', d.policy.ship.remote, row.refusedRef]);
        if (remote?.status !== 0) continue;
        const [oid, ref] = remote.stdout.trim().split('\t');
        if (!oid || ref !== row.refusedRef) continue;
        if (oid === row.head) {
          row.adopted = true;
          delete row.refusedRef;
          row.why = 'adopted';
          queueVerification();
          save();
        } else row.why = oid === row.since ? 'pending' : 'moved-during-adopt';
      }
      if (row.why === 'moved-during-adopt') {
        if (!row.reviewRequested) {
          recheckOwner();
          save();
        }
        // Never repeat the push or claim adoption on a later tick.
        if (!row.reviewRequested || !item) continue;
      }
      const parent = byId.get(pr);
      const owner = parent ? { ...parent, branch: parent.headRefName, head: parent.headRefOid } : undefined;
      const terminal = ended?.get(pr);
      if (row.why === 'moved-during-adopt' && !terminal) continue;
      if (row.adopted) {
        if (terminal?.state === 'MERGED') row.landed = true;
        if (terminal?.state === 'CLOSED') row.ownerClosed = true;
        finish();
        continue;
      }
      if (!item || !groups) continue;
      row.head = item.headRefOid;
      delete row.proposalHead;
      const branch = item.baseRefName === d.policy.ship.base ? owner?.branch ?? terminal?.headRefName : item.baseRefName;
      if (!branch) { note('owner-unread'); continue; }
      if (terminal && terminal.headRefName === branch && terminal.isCrossRepository === false) {
        if (terminal.state === 'MERGED') {
          // PR Steward consumes main-based drafts on its next inventory tick.
          if (item.baseRefName === d.policy.ship.base || row.why === 'retargeted-to-pr-steward' || ports.retargetProposal?.(id, d.policy.ship.base)) {
            open.delete(id);
            note('retargeted-to-pr-steward');
            save();
          } else note('retarget-failed');
        } else {
          row.closed = row.closed || ports.closeProposal?.(id) === true;
          if (row.closed) { row.stale = true; open.delete(id); }
          note(row.closed ? 'owner-closed' : 'close-failed:owner-closed');
        }
        continue;
      }
      if (!owner) { note('owner-unread'); continue; }
      if (owner.state !== 'OPEN' || owner.branch !== branch || owner.isCrossRepository !== false ||
          !SAFE_BRANCH.test(branch) || branch.startsWith('-') || branch.includes('..') || !/^[a-f0-9]{40}$/.test(owner.head)) {
        note('owner-unverified'); continue;
      }
      const seat = p.ownerTitle.exec(owner.title ?? '')?.[1] ?? branch.split('/')[0]!;
      const delegated = p.autoAcceptOwners.includes(seat);
      // PR updatedAt includes pushes and may also delay adoption on other activity.
      if (!delegated && !(now.getTime() - Date.parse(owner.updatedAt ?? '') >= p.idleMin * 60_000)) { note('recent-or-unknown-activity'); continue; }
      if (!delegated && (ports.ownerBusy?.(seat, branch) !== false || Object.values(ledger.batches).some(b =>
          b.state === 'placed' && (b.adopted?.branch === branch || b.adopted?.seat === seat || Object.values(b.repairHeads ?? {}).includes(owner.head))))) {
        note('owner-busy-or-unknown'); continue;
      }
      if (!ports.sealedGreen?.(id, row.head)) { note('no-sealed-green'); continue; }
      const git = ports.proposalGit;
      const remote = d.policy.ship.remote;
      if (!git || row.head === owner.head || git(['fetch', '-q', '--no-tags', '--no-write-fetch-head', remote, owner.head, row.head]).status !== 0) {
        note('ancestry-unverified'); continue;
      }
      const ancestor = git(['merge-base', '--is-ancestor', owner.head, row.head]);
      if (ancestor.status !== 0) {
        // A moved parent may contain other repairs. Only merge cleanly from the
        // encoded fork point. Never touch the conductor's checkout or index.
        const fork = git(['merge-base', owner.head, row.head]);
        if (ancestor.status !== 1 || fork.status !== 0 || !fork.stdout.trim().startsWith(groups.base!)) {
          note('ancestry-unverified'); continue;
        }
        const tree = git(['merge-tree', '--write-tree', owner.head, row.head]);
        if (tree.status !== 0 || !/^[a-f0-9]{40}$/.test(tree.stdout.trim())) { note('merge-conflict'); continue; }
        const merge = git(['commit-tree', tree.stdout.trim(), '-p', owner.head, '-p', row.head, '-m', 'Merge proposal #' + id + ' into #' + pr]);
        if (merge.status !== 0 || !/^[a-f0-9]{40}$/.test(merge.stdout.trim())) { note('merge-failed'); continue; }
        row.proposalHead = item.headRefOid;
        row.head = merge.stdout.trim();
      }
      const ref = 'refs/heads/' + branch;
      const lane = ports.hqLaneText?.();
      const receipt = lane == null ? null : hqLaneHead(lane, pr);
      if (lane == null || (receipt && owner.head.startsWith(receipt))) { note('lane-held-or-unread'); continue; }
      const previous = ledger.pregates[pr];
      if (previous?.state === 'running') { note('owner-pregate-running'); continue; }
      const refs = git(['ls-remote', '--refs', remote, ref, 'refs/heads/' + item.headRefName]);
      const lines = refs.stdout.trim().split('\n');
      if (refs.status !== 0 || !lines.includes(owner.head + '\t' + ref) ||
          !lines.includes(item.headRefOid + '\trefs/heads/' + item.headRefName)) { note('remote-moved'); continue; }
      // Ordinary fast-forward only. A concurrent divergent push wins.
      row.why = 'pushing';
      row.since = owner.head;
      row.refusedRef = ref;
      save();
      const pushed = git(['push', remote, row.head + ':' + ref], owner.head);
      if (pushed.status === null) continue;
      // Git can also report success without updating anything (already up to date).
      // An unconfirmed update needs a fresh owner head, never a retry of the push.
      const summary = /^ +([a-f0-9]+)\.\.([a-f0-9]+)\s+\S+ -> (\S+)\s*$/m.exec(
        [pushed.stderr, pushed.stdout].join('\n'));
      const confirmed = pushed.status === 0 && summary && owner.head.startsWith(summary[1]!) && row.head.startsWith(summary[2]!) &&
        (summary[3] === branch || summary[3] === ref);
      row.pushedFrom = summary?.[1];
      queueVerification();
      if (!confirmed) {
        row.why = 'moved-during-adopt';
        row.refusedRef = ref;
        save();
        if (pushed.status !== 0) log({ kind: 'push-refused', proposalPr: id, pr, ref });
        recheckOwner();
        note(row.why);
        continue;
      }
      row.adopted = true;
      delete row.refusedRef;
      row.why = 'adopted';
      save();
      finish();
    } catch { note(row.why === 'pushing' || row.why === 'moved-during-adopt' ? row.why : 'proposal-io-error'); }
    finally { if (row.adopted || row.closed || row.why === 'moved-during-adopt') save(); }
  }
  const all = Object.values(rows);
  sweep.counts = {
    adopted: all.filter(r => r.adopted).length, 'landed-after-adopt': all.filter(r => r.landed).length,
    'closed-stale': all.filter(r => r.stale).length, open: open.size,
    oldestOpenMin: Math.max(0, ...[...open.values()].map(x => Math.floor((now.getTime() - Date.parse(x.createdAt)) / 60_000) || 0)),
  };
  log({ kind: 'proposal-counts', ...sweep.counts });
}
