import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fedStatePath } from '../../../fed-state/ledger.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { launchZeroPath } from '../../../kit/gate-desk/live.js';
import { situationDir } from '../../../kit/liaison/live.js';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { observe, loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { runDoctorKit, runDoctorNode } from '../../../kit/bottleneck-doctor/node.js';
import { doctorHome } from '../../../kit/bottleneck-doctor/cycle.js';
import { MINUTE, type Facts } from '../../../kit/bottleneck-doctor/index.js';
import { frontRed } from '../../../kit/pipeline-council/index.js';
import { runCouncilNode, type Io } from '../../../kit/pipeline-council/node.js';
import type { SimWorldScenario } from '../types.js';

const replayAt = Date.parse('2026-12-14T00:16:00Z');
const testRunAt = Date.parse('2026-12-13T16:30:00Z');
const iso = (at: number) => new Date(at).toISOString();
const ago = (at: number, min: number) => iso(at - min * MINUTE);

function write(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value) + '\n');
}

function ledger(path: string, rows: unknown[]) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, rows.map(row => JSON.stringify(row) + '\n').join(''));
}

function throughput(root: string, at: number, greens: number, lands: number) {
  ledger(join(root, 'loops', 'throughput-controller.jsonl'), [{ at: iso(at), greens, lands }]);
}

export function reviewReplay(root: string, at: number) {
  throughput(root, at, 0, 1);
  write(join(root, 'loop-agents', 'review-loop', 'last-tick.json'), { at: ago(at, 11) });
  write(join(root, 'loop-agents', 'review-loop', 'review-loop.json'), {
    kpi: { at: iso(at), split: { supply: 1, blocked: 0, supplySince: [ago(at, 11)] } },
  });
  ledger(stageLedgerPath(root, 'review'), []);
  ledger(join(root, 'land-graph', 'train.jsonl'), Array.from({ length: 43 }, (_, i) => ({
    at: ago(at, 5), event: 'train.park-renew', pr: i + 100, head: 'abc',
    why: 'review hold (queued): review pending before boarding: no clearing review on this head',
  })));
  ledger(join(root, 'land-graph', 'ledger.jsonl'), Array.from({ length: 4 }, (_, i) => ({
    at: ago(at, 6), event: 'decision', action: 'refuse', pr: i + 100, cls: 'review-required',
  })));
}

export function testRunReplay(root: string, at: number) {
  throughput(root, at, 8, 1);
  write(join(situationDir(root), 'situation.json'), { at: iso(at), readyToClaimPerH: 4 });
  write(fedStatePath(root), { ts: iso(at), type: 'work', seat: 'hand-a', state: 'claimed' });
  write(join(deskRoot(root), 'last-scale.json'), {
    at: iso(at), lanes: [{ lane: 'test-run', oldestAgeMin: 44, queued: 148, running: 0 }],
  });
  write(launchZeroPath(root), { 'test-run': { since: ago(at, 21), lastAt: iso(at), queued: 148, room: 0, why: 'slots', ticks: 5 } });
}

const config = loadDoctor();
export const observeReplay = (root: string, at: number) => observe(root, at, config, {
  idle: async () => ({ idleWithWork: [], stalledHolders: [] }), env: { NODE_ENV: 'test' },
});

export function eventFacts(at: number, metrics: Facts['metrics']): Facts {
  return { at, metrics, throughputAt: iso(at), overloadedHosts: [],
    risk: { at: iso(at), schema: config.risk.schema, phase: 'doctor', sources: {} } };
}

async function judge(root: string, facts: Facts) {
  const outcome = await runDoctorKit('rank', { facts }, root);
  if (!outcome.result) throw new Error('Doctor rank did not return candidates');
  return runDoctorNode({
    nodeInput: { operation: 'judge' }, input: { vars: { stateRoot: root } },
    outputs: { observe: { facts }, rank: { result: outcome.result } },
  });
}

async function rank(root: string, facts: Facts) {
  return (await judge(root, facts)).draft;
}

async function prescribe(root: string, facts: Facts) {
  const judgment = await judge(root, facts);
  const result = await runDoctorNode({
    nodeInput: { operation: 'act' }, input: { vars: { stateRoot: root } },
    outputs: { observe: { facts }, judge: { candidate: judgment.candidate, draft: judgment.draft ?? null } },
  });
  if (!result.report) throw new Error('Doctor act did not return a report');
  await runDoctorNode({
    nodeInput: { operation: 'verify' }, input: { vars: { stateRoot: root } },
    outputs: { observe: { facts }, act: { report: result.report } },
  });
  return result.report;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BOTTLENECK-DOCTOR-REAL-BOTTLENECK',
    title: 'Real ledger replays identify stopped review and the aged test-run backlog',
    async run(ctx) {
      const reviewRoot = join(ctx.universeRoot, 'review');
      const testRoot = join(ctx.universeRoot, 'test-run');
      reviewReplay(reviewRoot, replayAt);
      testRunReplay(testRoot, testRunAt);
      const review = await observeReplay(reviewRoot, replayAt);
      const testRun = await observeReplay(testRoot, testRunAt);
      const prescriptions = [await rank(reviewRoot, review), await rank(testRoot, testRun)];
      const actual = [review.metrics.review_waiting, review.metrics.review_held_prs, review.metrics.review_train_waiting,
        review.metrics.review_tick_health, prescriptions[0]?.stage, prescriptions[0]?.cause_key,
        testRun.metrics.test_run_queued, testRun.metrics.test_run_oldest_wait, testRun.metrics.test_run_running,
        testRun.metrics.test_run_queued_not_running, prescriptions[1]?.stage, prescriptions[1]?.cause_key];
      const expected = [1, 4, 43, 1, 'review', 'review_tick_health', 148, 44, 0, 21, 'judge', 'test_run_oldest_wait'];
      ctx.recorder.event('doctor-ledger-replay', { actual, prescriptions });
      return JSON.stringify(actual) === JSON.stringify(expected)
        && prescriptions[1]?.cause_reason?.includes('ready_to_claim_per_hour is not binding')
        ? { ok: true } : { ok: false, reason: 'Replay prescriptions or source readings differed', diff: JSON.stringify({ actual, expected, prescriptions }) };
    },
  },
  {
    id: 'BOTTLENECK-DOCTOR-REAL-BOTTLENECK-EDGES',
    title: 'Binding supply and existing pregate, judge and land prescriptions',
    async run(ctx) {
      const input: Facts['metrics'][] = [
        { ready_to_claim_per_hour: 4, idle_with_work: 1, lands_per_hour: 1 },
        { pregate_waiting: 8, lands_per_hour: 1 },
        { greens_per_hour: 0, lands_per_hour: 55 },
        { greens_per_hour: 0, lands_per_hour: 1, train_stall_min: 50 },
      ];
      const actual = await Promise.all(input.map(async metrics => (await rank(ctx.universeRoot, eventFacts(replayAt, metrics)))?.cause_key));
      const expected = ['ready_to_claim_per_hour', 'pregate_waiting', 'greens_per_hour', 'train-stall'];
      const stalledRoot = join(ctx.universeRoot, 'ineffective');
      const misses = config.policy.selection!.no_improvement_after;
      const followUps: Array<string | null | undefined> = [];
      for (let tick = 0; tick <= misses; tick++) {
        const at = testRunAt + tick * MINUTE;
        testRunReplay(stalledRoot, at);
        const report = await prescribe(stalledRoot, await observeReplay(stalledRoot, at));
        followUps.push(report?.cause);
      }
      const state = JSON.parse(readFileSync(join(doctorHome(stalledRoot), 'state.json'), 'utf8'));
      const persisted = state.followUps?.test_run_oldest_wait?.misses;
      ctx.recorder.event('doctor-edge-prescriptions', { actual, followUps, persisted });
      return JSON.stringify(actual) === JSON.stringify(expected)
        && followUps.slice(0, -1).every(cause => cause === 'test_run_oldest_wait')
        && followUps.at(-1) === 'lands_per_hour' && persisted === misses
        ? { ok: true } : { ok: false, reason: 'Edge prescriptions differed', diff: JSON.stringify({ actual, expected, followUps, persisted }) };
    },
  },
  {
    id: 'BOTTLENECK-DOCTOR-REAL-BOTTLENECK-EVENT',
    title: 'Synthetic review and test-run observations through doctor and council nodes',
    async run(ctx) {
      const common = { ready_to_claim_per_hour: 4, 'target:lands_per_hour': 50, idle_with_work: 0,
        claim_requests_unanswered: 0, lands_per_hour: 1 };
      const facts = [
        eventFacts(replayAt, { ...common, review_tick_health: 1, review_waiting: 1, review_held_prs: 4, review_tick_gap_min: 11 }),
        eventFacts(testRunAt, { ...common, review_tick_health: 0, test_run_queued: 148, test_run_oldest_wait: 44, test_run_queued_not_running: 21 }),
      ];
      const actual = await Promise.all(facts.map(async (observation, index) => {
        const doctorRoot = join(ctx.universeRoot, `doctor-event-${index}`);
        await prescribe(doctorRoot, observation);
        const tick = JSON.parse(readFileSync(join(doctorHome(doctorRoot), 'last-tick.json'), 'utf8'));
        const io: Io = {
          readSources: async () => ({
            doctor: { ok: true, value: { metrics: observation.metrics } },
            job_capacity: { ok: true, value: { last: { at: iso(observation.at), lanes: index === 0 ? [] : [
              { lane: 'test-run', oldestAgeMin: 44, queued: 148, running: 0 },
            ] } } },
          }),
          now: () => observation.at,
          post: () => {},
          capacity: () => [],
        };
        const input = { vars: { stateRoot: join(ctx.universeRoot, `council-event-${index}`) } };
        // the node's return is a union over every operation (board · core4 rows carry no table) — this scene reads gather / prescribe
        const gather = await runCouncilNode({ nodeInput: { operation: 'gather' }, input, outputs: {} }, io) as { table?: Parameters<typeof frontRed>[0] };
        if (!gather.table || !frontRed(gather.table)) throw new Error('Council gather did not select a stage');
        const council = await runCouncilNode({ nodeInput: { operation: 'prescribe' }, input, outputs: { gather } }, io) as { signal?: string };
        return { doctor: tick.cause, reason: tick.cause_reason, council: council.signal };
      }));
      const expected = ['review_tick_health', 'test_run_oldest_wait'];
      ctx.recorder.event('doctor-event-prescriptions', { actual });
      return actual.every((row, index) => row.doctor === expected[index] && row.council === expected[index]
          && row.reason?.includes('ready_to_claim_per_hour is not binding'))
        && actual[0]?.reason?.includes('review_tick_gap_min=11')
        ? { ok: true } : { ok: false, reason: 'Event prescriptions or last-tick reasons differed', diff: JSON.stringify({ actual, expected }) };
    },
  },
];
