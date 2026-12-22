import { gitText, type JobInput } from '../compute-grant/spot-hq.js';
import type { BatchGoalRow, ConductorDeps } from './graph-nodes.js';
import { workLimitsStep } from '../../worker/work-limits.js';
import { hqLaneHead, repairPushRight } from './foreign-pr.js';
import type { FleetConductorPolicy } from './index.js';

export type GatewayRepair = { pr: number; branch: string; head: string };

export function stillAuthorized(d: ConductorDeps, target: GatewayRepair) {
  const v = d.ports.prView(target.pr);
  const lane = d.ports.hqLaneText?.();
  if (!v || v.isCrossRepository !== false || v.branch !== target.branch || v.head !== target.head ||
      v.title === undefined || lane == null || v.branch === d.policy.ship.base) return false;
  return repairPushRight(target.pr, { ...v, branch: v.branch, title: v.title, labels: v.labels ?? [] },
    hqLaneHead(lane, target.pr), d.policy.foreignPr).right === 'push';
}

/** A relay mission for a spot that takes its work from the queue. */
export const gatewayMission = (id: string, repo: string, host: string, head: string, budget: number, scope: object, goal: string) =>
  ({ id, repo, host, head, budget, kind: 'mission' as const, steps: [{ ...scope, goal, ...workLimitsStep() }] });

export function gatewayInput(repo: string, policy: FleetConductorPolicy, id: string, host: string, target: string,
  goal: BatchGoalRow, model: string | undefined): { input: JobInput; main: string } {
  const git = (...args: string[]) => gitText(repo, args);
  const { remote, base } = policy.ship;
  const mainRef = 'refs/remotes/' + remote + '/' + base;
  const main = git('rev-parse', mainRef);
  const common = { id, host, target, budget: policy.yield.missionDeadlineMin * 60_000 };
  if (!goal.pr) return { main, input: { ...common, head: main, ref: mainRef, kind: 'fleet-goal', steps: [{ ...goal, model, ...workLimitsStep() }] } };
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
    const text = goal.goal.replace(/The capsule note above names the PR[^]*?(?=Rules \(read|$)/,
      'Fix the reported failure within the assigned paths. Verify and commit locally.\n');
    const step = { id: goal.id, cellId: goal.cellId, files, model, ...workLimitsStep(),
      goal: `Repair PR #${repair.pr} from ${repair.head}. No GitHub access. Commit locally without merging or pushing. HQ publishes the repair.\n${text}` };
    return { main, input: { ...common, head: repair.head, ref, kind: 'land-repair', steps: [step] } };
  } finally { git('update-ref', '-d', pin); }
}
