import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, walkConductorGraph } from '../../../kit/fleet-conductor/graph-nodes.js';
import { runHostEnvSuspectedRegression } from '../ops/fail-struct-332d5c4357b7e9e429a7-265.js';
import { splitFixture } from '../ops/fleet-decompose-launch-via-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL_ID = 'FU-RECOVERY-332D5C4357B7E9E429A7-265';
class RetryFailure extends Error {}

async function recoveryProof(root: string, prState: 'OPEN' | 'CLOSED' = 'OPEN') {
  mkdirSync(root, { recursive: true });
  const sub = {
    id: CELL_ID,
    title: 'Restore recovery unit',
    doneWhen: 'Recovery unit is placed again and harvested with its PR open',
    files: ['src/kit/director-catch/live.ts', 'src/land-graph/train/live.ts'],
    dependsOn: [],
    sim: 'eln sim new ops/' + CELL_ID,
  };
  const parent = { id: 'RECOVERY-PARENT', goal: 'Restore recovery' };
  const plan = { subcells: [sub] };
  const envelope = JSON.stringify({
    plan: { slots: { slots: 1 } },
    envelopes: [{ id: CELL_ID, state: 'failed', summary: 'mission startup failed before receipt' }],
  });
  let result:
    | {
        first: number;
        second: number;
        paths: string[][];
        views: number[];
        status: string | undefined;
        pr: number | null | undefined;
        batches: string[];
        trace: string[];
      }
    | undefined;
  const done = new Error('fixture completed');
  const { worker, d, trace } = await splitFixture(root, async () => {
    const before = readLedger(d).goals[CELL_ID]!;
    const first = trace.filter(row => row.startsWith('sim-host:' + CELL_ID + ':')).length;
    d.ports.readBatch = () => envelope;
    const retryDeps = { ...d, policy: { ...d.policy, yield: { ...d.policy.yield, explorationShare: 1, forcedCapsule: false } } };
    d.ports.missionAvailable = () => ({ door: 'native', why: 'fixture' });
    d.ports.launchMission = (host, batch) => {
      trace.push(`${host}:${CELL_ID}:mission:${batch}`);
      return { ok: true, id: 'recovery-mission' };
    };
    d.ports.readMission = () => ({ status: 'running', id: 'recovery-mission' });
    const retry = await walkConductorGraph(retryDeps);
    const after = readLedger(d).goals[CELL_ID]!;
    const batch = after.batch ? readLedger(d).batches[after.batch] : undefined;
    const second =
      after.status === 'placed' && !!after.batch && after.batch !== before.batch && !!batch
        ? trace.filter(row => row.startsWith('sim-host:' + CELL_ID + ':')).length
        : 0;
    if (first !== 1 || second !== 2) {
      throw new RetryFailure(`${CELL_ID} was not placed again after its first capsule failed`);
    }
    const views: number[] = [];
    d.ports.prView = pr => {
      views.push(pr);
      return { state: prState, isDraft: false, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', branch: 'sim/recovery' };
    };
    const doneSummary = `CHILD_RESULT ${CELL_ID} pr=50101 head=aaaaaaaaaaaa`;
    d.ports.readBatch = () =>
      JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: CELL_ID, state: 'done', summary: doneSummary }] });
    d.ports.readMission = () => ({ status: 'done', summary: doneSummary });
    const harvest = await walkConductorGraph(retryDeps);
    const goal = readLedger(d).goals[CELL_ID];
    result = {
      first,
      second,
      paths: [retry.path, harvest.path],
      views,
      status: goal?.status,
      pr: goal?.pr,
      batches: [before.batch!, after.batch!],
      trace: [...trace],
    };
    throw done;
  });
  const registered = await worker.register(sub, parent, plan);
  if (!registered.ok) throw new Error(registered.detail);
  try {
    await worker.runSubCell(sub, 1, parent, plan);
  } catch (error) {
    if (error !== done) throw error;
  }
  if (!result) throw new Error('Fixture did not observe harvest');
  return result;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-332D5C4357B7E9E429A7-265-PROOF',
    title: 'Prove host-verdict scoping, re-placement after first capsule failure, and open-PR harvest for FU-RECOVERY-332D5C4357B7E9E429A7-265',
    async run(ctx) {
      // C1: verify the landed shard-verdict scoping regression (main, mode, non-infra, old main-less rows) via runShard + catchTick.
      const c1 = await runHostEnvSuspectedRegression(ctx);
      if (!c1.ok) return c1;

      try {
        // E1: FU-RECOVERY-332D5C4357B7E9E429A7-265 is placed again after its first capsule failed.
        const observed = await recoveryProof(join(ctx.universeRoot, 'recovery-open'), 'OPEN');
        ctx.recorder.event('recovery.retry-harvest', observed);
        if (
          observed.first !== 1 ||
          observed.second !== 2 ||
          observed.batches[0] === observed.batches[1] ||
          observed.paths[0].join(',') !== 'read,route,harvest,autopsy,execution,place,cards,pregate,pass,report'
        ) {
          return simWorldFailure(`${CELL_ID} was not placed again after its first capsule failed`, JSON.stringify(observed));
        }

        // U1: The fleet conductor harvests FU-RECOVERY-332D5C4357B7E9E429A7-265 with its PR open.
        if (observed.status !== 'done' || observed.pr !== 50101) {
          return simWorldFailure('Fleet conductor did not harvest FU-RECOVERY-332D5C4357B7E9E429A7-265 with its PR open', JSON.stringify(observed));
        }

        return { ok: true };
      } catch (error) {
        if (error instanceof RetryFailure) return simWorldFailure(error.message);
        throw error;
      }
    },
  },
];
