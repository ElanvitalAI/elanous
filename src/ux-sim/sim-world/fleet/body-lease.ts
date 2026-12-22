// BODY-LEASE. S: HQ loses a machine that is still working. Q: how is the same goal never worked on, or published, by two bodies? A: HQ renews a
// mark on the machine; a body that is not renewed stops on its own clock, and HQ starts another only after that, or on the cloud's word.
// Observation: renewals and `old-body-unconfirmed`. Decision: placement.body_lease. Recovery: the goal waits, then moves without an attempt spent.
// Both halves are the shipped code; the network, the two clocks (seven hours apart) and the minutes are synthetic.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { leaseJudge } from '../../../worker/body-lease.js';
import type { SimWorldScenario } from '../types.js';

type Edge = 'hq-out-35' | 'wakes-at-40' | 'hq-back' | 'old-build' | 'machine-gone' | 'renewed' | 'left-but-working';
const MIN = 60_000, HQ_T0 = Date.parse('2026-12-22T00:00:00.000Z'), BODY_T0 = HQ_T0 + 7 * 60 * MIN;

export function leaseScene(root: string, edge: Edge) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const policy = loadFleetConductorPolicy();
  const goal = { id: 'g', title: 'g', done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'placed', at: new Date(HQ_T0).toISOString(),
    attempts: 0, triedHosts: [], goal: 'Synthetic goal', batch: 'b', host: 'old-host' } as unknown as GoalRow;
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { g: goal }, batches: { b: { id: 'b', host: 'old-host', goals: ['g'], at: goal.at, state: 'placed', account: null, executionPath: 'subagent' } } }));
  let t = 0, mark: { text: string; writtenAt: number } | null = null, readers = false, stoppedAt: number | null = null, movedAt: number | null = null, publishedAfterMove = false;
  const cut = 10; // the last minute HQ reaches the machine
  // What the machine cannot do: be reached (network), or run at all (asleep).
  const reachable = () => edge === 'renewed' || edge === 'left-but-working' || t <= cut || (edge === 'hq-out-35' && t >= cut + 35) || (edge === 'hq-back' && t >= cut + 20);
  const asleep = () => edge === 'wakes-at-40' && t > cut && t < cut + 40;
  const hqUp = () => !((edge === 'hq-out-35' && t > cut && t < cut + 35) || (edge === 'hq-back' && t > cut && t < cut + 20));
  const judge = leaseJudge(() => mark, () => BODY_T0 + t * MIN);
  if (edge !== 'old-build') readers = true;
  const ports = { hosts: () => edge === 'left-but-working' && t > cut ? ['new-host'] : ['old-host', 'new-host'], mail: () => {}, mergedOnMain: () => false, goingAway: () => edge === 'machine-gone' && t > cut,
    renewLeases: (_host: string, ids: readonly string[], text: string) => { if (!reachable()) return null; mark = { text, writtenAt: BODY_T0 + t * MIN }; return new Map(ids.map(id => [id, readers])); },
    readBatch: () => reachable() ? stoppedAt === null ? null : JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'g', state: 'stopped', summary: 'batch stopped: HQ stopped renewing this body for 30 min; the work is kept and no PR is opened' }] }) : { unreachable: 'ssh: Operation timed out' },
  } as unknown as ConductorPorts;
  const alive = () => stoppedAt === null && !(edge === 'machine-gone' && t > cut);
  for (t = 0; t <= 240 && movedAt === null; t++) {
    // On the minute the machine wakes its own look comes first, then the PR it was about to open.
    if (alive() && !asleep() && readers && judge().lost) stoppedAt = t;
    if (hqUp() && t % 10 === 0) {
      const d = { dir, runId: `t${t}`, now: new Date(HQ_T0 + t * MIN), policy, ports };
      nodeHarvest(d); nodeAutopsy(d);
      if (readLedger({ dir }).goals.g!.status === 'verified') movedAt = t;
    }
    if ((edge === 'renewed' && t === 120) || (edge === 'left-but-working' && t === 230)) break; // 230: past lost_after_min 180, inside a 240 minute goal
  }
  if (movedAt !== null && edge !== 'old-build') { t = movedAt; publishedAfterMove = alive(); }
  const g = readLedger({ dir }).goals.g!;
  const events = join(dir, 'events.jsonl'), log = existsSync(events) ? readFileSync(events, 'utf8') : '';
  return { stoppedAt, movedAt, bothAlive: publishedAfterMove, attempts: g.attempts, waited: log.includes('old-body-unconfirmed'), state: g.status };
}

const CASES: Record<Edge, { title: string; want: ReturnType<typeof leaseScene> }> = {
  renewed: { title: 'A body HQ keeps renewing is left alone', want: { stoppedAt: null, movedAt: null, bothAlive: false, attempts: 0, waited: false, state: 'placed' } },
  'left-but-working': { title: 'A host that left placement but still answers keeps its body past 180 minutes, up to the 240 a goal may take', want: { stoppedAt: null, movedAt: null, bothAlive: false, attempts: 0, waited: true, state: 'placed' } },
  'hq-out-35': { title: 'HQ is gone for 35 minutes: the body stops at 30, and the goal moves once HQ reads that it stopped', want: { stoppedAt: 40, movedAt: 50, bothAlive: false, attempts: 0, waited: false, state: 'verified' } },
  'wakes-at-40': { title: 'A machine asleep for 40 minutes looks at the mark first when it wakes, and stops before it can publish', want: { stoppedAt: 50, movedAt: 60, bothAlive: false, attempts: 0, waited: true, state: 'verified' } },
  'hq-back': { title: 'HQ returns after 20 minutes and renews before it judges: nothing is stopped or moved', want: { stoppedAt: null, movedAt: null, bothAlive: false, attempts: 0, waited: false, state: 'placed' } },
  'old-build': { title: 'A body whose build does not read the mark: its goal waits 180 minutes', want: { stoppedAt: null, movedAt: 190, bothAlive: false, attempts: 0, waited: true, state: 'verified' } },
  'machine-gone': { title: 'The cloud says the machine is going away: the goal moves without the wait', want: { stoppedAt: null, movedAt: 20, bothAlive: false, attempts: 0, waited: false, state: 'verified' } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = (Object.keys(CASES) as Edge[]).map(edge => ({ id: `BODY-LEASE-${edge.toUpperCase()}`, title: CASES[edge].title,
  async run(ctx) {
    const r = leaseScene(ctx.universeRoot, edge), want = CASES[edge].want;
    return JSON.stringify(r) === JSON.stringify(want) ? { ok: true as const } : { ok: false as const, reason: 'two bodies could hold one goal', diff: JSON.stringify({ r, want }) };
  } }));
