import { gitText, type JobInput } from '../compute-grant/spot-hq.js';
import type { BatchGoalRow, ConductorDeps } from './graph-nodes.js';
import { workLimitsStep } from '../../worker/work-limits.js';
import { hqLaneHead, repairPushRight } from './foreign-pr.js';
import { idleHours, personKept } from './idle-branch.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { heldMark, loadReviewHoldPolicy } from '../../land-graph/review-hold.js';
import { holdKeepsRepair } from './light-repair.js';
import type { FleetConductorPolicy } from './index.js';

export type GatewayRepair = { pr: number; branch: string; head: string;
  /** It conflicts with main: the body starts from `start`, HQ's merge of main into the head, with the conflicts marked in the files */ merge?: true; start?: string;
  /** The fleet took the branch over when its owner left it at this head (`orphan-archived`) */ adopted?: true;
  /** It is a seat's branch that nobody has moved for a while (idle-branch.ts) */ idle?: true;
  /** Ship to the fleet-owned proposal, never to the seat's branch. */ proposal?: string };

export function stillAuthorized(d: ConductorDeps, target: GatewayRepair) {
  const v = d.ports.prView(target.pr);
  const lane = d.ports.hqLaneText?.();
  if (!v || v.isCrossRepository !== false || v.branch !== target.branch || v.head !== target.head ||
      v.title === undefined || lane == null || v.branch === d.policy.ship.base) return false;
  const right = repairPushRight(target.pr, { ...v, branch: v.branch, title: v.title, labels: v.labels ?? [], idleHours: () => idleHours(d, { pr: target.pr, branch: v.branch!, head: v.head, title: v.title!, labels: v.labels ?? [] }, true) },
    hqLaneHead(lane, target.pr), d.policy.foreignPr, target.adopted && !v.isDraft ? target.head : undefined);
  if (!target.proposal) return right.right === 'push';
  try {
    const commitAt = d.headAt ? d.headAt(target.head) : d.ports.headTimes?.([target.head]).get(target.head);
    let observedAt = 0;
    try {
      const moves = JSON.parse(readFileSync(join(d.dir, 'open-heads.json'), 'utf8')) as Record<string, { head: string; at: number }>;
      const row = moves[String(target.pr)];
      if (row && row.head !== target.head) return false;
      if (row) { if (!Number.isFinite(row.at)) return false; observedAt = row.at; }
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
    const made = commitAt === undefined ? undefined : Math.max(commitAt, observedAt);
    const now = d.liveNow?.() ?? d.now, named = { title: v.title, labels: v.labels ?? [] };
    return right.right !== 'refuse' && !/^release\//i.test(target.branch) && !lane.split('\n').some(x => x.split('|')[0]!.trim() === String(target.pr)) && !d.policy.foreignPr.keepPrs.includes(target.pr) && !personKept(named) &&
      !heldMark(named, loadReviewHoldPolicy()) && !holdKeepsRepair(d.ports.landHold?.(target.pr) ?? null) &&
      typeof made === 'number' && Number.isFinite(made) && d.policy.foreignPr.idlePushH > 0 &&
      +now - made >= d.policy.foreignPr.idlePushH * 3_600_000 &&
      (right.right === 'proposal' ? right.proposal === target.proposal : right.idle?.proposal === target.proposal) &&
      d.ports.branchWork?.(target.branch, target.head, true) === null;
  } catch { return false; }
}

/** A relay mission for a spot that takes its work from the queue. */
export const gatewayMission = (id: string, repo: string, host: string, head: string, budget: number, scope: object, goal: string, backend?: string) =>
  ({ id, repo, host, head, budget, kind: 'mission' as const, steps: [{ ...scope, goal, ...(backend ? { model: `hq:${backend}` } : {}), ...workLimitsStep() }] });

/** REPAIR-KEEPS-WHAT-A-TEST-ASKS (12-24 to 12-25: 64 finished repairs in 24 hours were refused for a test line the body had changed, and no body had been
 *  told that HQ compares them). */
export const KEEPS_TESTS = 'Every test of this pull request stays, and so does each of its lines with expect, assert, test( or it(, word for word: HQ compares them and refuses the repair when one is gone or changed. Repair the code. A new test goes beside the old ones.';
/** The goal text without the steps that need GitHub: the write to the pull request stays with HQ. */
export const localRepairText = (goal: string, files: string, why?: string | null, conflicts?: readonly string[]): string => goal.replace(/The capsule note above names the PR[^]*?(?=Rules \(read|$)/,
  () => `${conflicts?.length ? `HQ already merged main into this folder, and these files conflict: ${conflicts.join(', ')}. Where both sides changed the same lines they hold conflict markers. Resolve every one so that what the pull request does and what main does both still work. Take no test and no assertion of either side away. Run the tests of those files. Do not merge again and leave no marker.\n` : ''}Fix the reported failure within ${files}. ${KEEPS_TESTS} Verify and commit locally.\n${why ? `\nWhat was refused, as the board has it (HQ pushes, so skip its steps that push or ask GitHub):\n${why}\n\n` : ''}`);

export function gatewayInput(repo: string, policy: FleetConductorPolicy, id: string, host: string, target: string,
  goal: BatchGoalRow, model: string | undefined, capsuleKind: 'subagent' | 'child-harness' = 'child-harness'): { input: JobInput; main: string } {
  const git = (...args: string[]) => gitText(repo, args);
  const { remote, base } = policy.ship;
  const mainRef = 'refs/remotes/' + remote + '/' + base;
  const main = git('rev-parse', mainRef);
  const common = { id, host, target, budget: policy.yield.missionDeadlineMin * 60_000 };
  if (!goal.pr) return { main, input: { ...common, ...(capsuleKind === 'subagent' ? { capsule: 'subagent' as const } : {}), head: main, ref: mainRef, kind: 'fleet-goal', steps: [{ ...goal, model, ...workLimitsStep() }] } };
  const repair = goal.gatewayRepair;
  if (!repair || repair.pr !== goal.pr || repair.branch === base) throw Error('Missing gateway repair target');
  const ref = 'refs/heads/' + repair.branch;
  git('check-ref-format', ref);
  const pin = 'refs/spot/repair/' + id;
  try {
    git('fetch', '--no-tags', '--no-write-fetch-head', remote, ref + ':' + pin);
    if (git('rev-parse', pin) !== repair.head) throw Error('Repair head moved before dispatch');
    const files = goal.files.length ? goal.files :
      git('diff', '--no-renames', '--name-only', '-z', main + '...' + repair.head).split('\0').filter(Boolean);
    if (!files.length) throw Error('Gateway requires scoped repair');
    // Keep the PR write contract on HQ. A capsule with a pr field would try to resolve and push it itself.
    // Placement already supplied the refusal and the named cell; do not replace them here.
    const text = goal.goal;
    const step = { id: goal.id, cellId: goal.cellId, files, model, ...workLimitsStep(),
      goal: `Repair PR #${repair.pr} from ${repair.head}. No GitHub access. Commit locally without merging or pushing. HQ publishes the repair.\n${text}` };
    return { main, input: { ...common, head: repair.head, ref, kind: 'land-repair', steps: [step] } };
  } finally { git('update-ref', '-d', pin); }
}
