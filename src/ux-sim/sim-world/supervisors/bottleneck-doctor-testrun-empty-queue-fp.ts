import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { diagnoseBottleneck } from '../../../cli/op-elan-bottleneck-doctor.js';
import { MINUTE } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { runDoctorNode } from '../../../kit/bottleneck-doctor/node.js';
import { launchZeroPath } from '../../../kit/gate-desk/live.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { runCouncilNode, type Io } from '../../../kit/pipeline-council/node.js';
import type { SignalVerdict } from '../../../kit/pipeline-council/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const scene = 'BOTTLENECK-DOCTOR-TESTRUN-EMPTY-QUEUE-FP';
const config = loadDoctor();
const at = Date.parse('2026-12-14T00:16:00Z');
const iso = (time: number) => new Date(time).toISOString();
const oldestSignal = 'test_run_oldest_wait';
const dispatchSignal = 'test_run_queued_not_running';

async function replay(root: string, queued: number | undefined, snapshotAt = at) {
  const last = { at: iso(snapshotAt), lanes: [{ lane: 'test-run', queued, running: 0, oldestAgeMin: 44 }] };
  mkdirSync(deskRoot(root), { recursive: true });
  writeFileSync(join(deskRoot(root), 'last-scale.json'), JSON.stringify(last));
  writeFileSync(launchZeroPath(root), JSON.stringify({
    'test-run': { since: iso(at - 21 * MINUTE), lastAt: iso(at), queued: 148 },
  }));
  const facts = await observe(root, at, config, {
    idle: async () => ({ idleWithWork: [], stalledHolders: [] }),
    env: { ...process.env, NODE_ENV: 'test', LAND_TRAIN_QUEUE: '' },
  });
  return { facts, last, ...diagnoseBottleneck(facts, config) };
}

async function compare(root: string, queued: number | undefined, snapshotAt = at) {
  const { facts, last, prescription } = await replay(root, queued, snapshotAt);
  const io: Io = {
    // Replay the responses at the council's CLI and ledger boundaries. The dispatch metric
    // can outlive its queue in the previous doctor observation.
    readSources: async () => ({
      job_capacity: { ok: true, value: { last } },
      doctor: { ok: true, value: { at: iso(at), metrics: { [dispatchSignal]: 21 } } },
    }),
    now: () => at,
    post: () => {},
    capacity: () => [],
  };
  const input = { vars: { stateRoot: root } };
  // the node's return is a union over every operation (board · core4 rows carry no verdicts) — this scene reads gather / prescribe
  const gather = await runCouncilNode({ nodeInput: { operation: 'gather' }, input, outputs: {} }, io) as { verdicts?: SignalVerdict[] };
  const council = await runCouncilNode({ nodeInput: { operation: 'prescribe' }, input, outputs: { gather } }, io) as { signal?: string };
  const { metrics } = facts;
  return {
    capacity: [metrics.test_run_queued, metrics.test_run_running, metrics.test_run_oldest_wait],
    doctor: prescription?.metric ?? null,
    council: council.signal ?? null,
    red: [oldestSignal, dispatchSignal].map(id => {
      const verdict = gather.verdicts?.find(row => row.id === id);
      if (!verdict) throw new Error(`Missing council verdict for ${id}`);
      return verdict.red;
    }),
  };
}

function check(ctx: SimWorldScenarioContext, actual: Record<string, unknown>, expected: Record<string, unknown>): SimWorldScenarioOutcome {
  ctx.recorder.event('test-run-capacity-replay', actual);
  return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
    : { ok: false, reason: 'Test-run readings or prescriptions differed', diff: JSON.stringify({ actual, expected }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: scene,
    title: 'Empty and unmeasured test-run queues suppress stale wait and dispatch signals',
    async run(ctx) {
      const empty = await compare(join(ctx.universeRoot, 'empty'), 0);
      const missing = await compare(join(ctx.universeRoot, 'missing-queue'), undefined);
      return check(ctx, { empty, missing }, {
        empty: { capacity: [0, 0, 0], doctor: null, council: null, red: [false, false] },
        missing: { capacity: [null, 0, 44], doctor: null, council: null, red: [null, null] },
      });
    },
  },
  {
    id: `${scene}-EDGES`,
    title: 'Doctor and council prescribe fresh backlog and discard expired capacity',
    async run(ctx) {
      const maxAge = config.policy.checks[oldestSignal]!.signal!.all[0]!.measure.freshness!.max_age_min;
      const fresh = await compare(join(ctx.universeRoot, 'fresh'), 148, at - maxAge * MINUTE);
      const expired = await compare(join(ctx.universeRoot, 'expired'), 148, at - (maxAge + 1) * MINUTE);
      return check(ctx, { fresh, expired }, {
        fresh: { capacity: [148, 0, 44], doctor: 'test_run_oldest_wait', council: 'test_run_oldest_wait', red: [true, true] },
        expired: { capacity: [null, null, null], doctor: null, council: null, red: [null, null] },
      });
    },
  },
  {
    id: `${scene}-EVENT`,
    title: 'An empty capacity snapshot with aged wait creates no prescription in the test universe',
    async run(ctx) {
      const root = ctx.universeRoot;
      const { facts, selection, prescription } = await replay(root, 0);
      const { report } = await runDoctorNode({
        nodeInput: { operation: 'act' }, input: { vars: { stateRoot: root } },
        outputs: { observe: { facts }, judge: { candidate: selection.candidates[0], draft: prescription } },
      });
      return check(ctx, { cause: report?.cause, reason: report?.cause_reason, prescribed: report?.outcome === 'prescribed' }, {
        cause: null, reason: 'test-run 큐 0', prescribed: false,
      });
    },
  },
];
