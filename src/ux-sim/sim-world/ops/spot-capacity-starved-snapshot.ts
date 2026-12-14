import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseCapacityPolicy, planScale } from '../../../kit/gate-desk/capacity.js';
import { dispatchOnce, finish, submit } from '../../../kit/gate-desk/index.js';
import { jobKindsPath, liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { prFactsJobInput } from '../../../kit/pr-facts/envelope.js';
import { claimLaunch, finishLaunch, launchKeyOf, listLaunches, parseRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, requestFire, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const scene = 'SPOT-CAPACITY-STARVED-SNAPSHOT';
const spot = 'guardian-spot-workers';
const minute = 60_000; // unit conversion for the simulated clock
const t0 = Date.parse('2026-12-13T15:07:00Z');
const repo = resolve(import.meta.dir, '../../../..');
const kinds = loadJobKinds();
const params = { pr: '42', head: 'a'.repeat(40), old: 'none', policyHash: 'd'.repeat(64), build: 'b'.repeat(40), main: 'c'.repeat(40) };
const oldToken = createHash('sha256').update(JSON.stringify([params.policyHash, params.main])).digest('hex');

async function triggerReplay(ctx: SimWorldScenarioContext, kind: 'core' | 'edges' | 'event') {
  const stateRoot = join(ctx.universeRoot, 'triggers');
  const root = join(ctx.universeRoot, 'install');
  mkdirSync(join(root, 'graphs/triggers'), { recursive: true });
  const policy = parseRunTimeoutPolicy(readFileSync(join(repo, 'graphs/policies/trigger-registry.yaml'), 'utf8'));
  const rate = policy.startRate!;
  const shed = kind === 'edges';
  const max = shed ? rate.shed!.max : rate.max;
  const reserveStarts = Math.min(rate.supervisorMax!, max - 1);
  let clock = t0 + ctx.seed * 10 * minute;
  let pid = 1000;
  const db = openTriggerRegistry(stateRoot);
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState: stateRoot },
    runGraph: async () => { throw new Error('expected detached launch'); },
    postCard: async () => 'card', scheduleAction: async () => {},
    launcher: {
      root, timeouts: policy, alive: () => true, stop: () => 'stopped',
      load: () => ({ load1: shed ? rate.shed!.load1PerCore + 1 : 0, ncpu: 1 }),
      start: async () => ({ pid: pid++, pidStartedAt: new Date(clock).toISOString() }),
    },
  };
  const register = (graphId: string, lane?: 'reflex') => {
    const file = `graphs/triggers/${graphId}.yaml`;
    writeFileSync(join(root, file), `graph_id: ${graphId}\n`);
    registerTrigger(db, { graphId, file, owner: 'SIM-OWNER', cron: '7-57/10 * * * *', timeZone: 'UTC',
      goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: graphId === spot ? 45 : 5,
      maxAttempts: 2, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30, ...(lane ? { lane } : {}) },
    { now: new Date(clock - minute), packageRoot: root });
  };
  let starts = 0;
  let defers = 0;
  let recent = 0;
  let supervisorStarted = false;
  let reflexStarted = false;
  try {
    register(spot);
    const supervisor = policy.reserve!.graphs[0]!;
    if (shed) {
      register(supervisor);
      register('sim-reflex', 'reflex');
    }
    const windows = kind === 'core' ? 10 : shed ? 2 : 1;
    for (let window = 0; window < windows; window++) {
      const at = new Date(clock).toISOString();
      // These completed starts came from other processes during the same start-rate window.
      // On the first shed window earlier processes filled the reserve, leaving one start.
      // On the second it fills the last start under the shed cap.
      const fillReserve = shed && window === 0;
      const preload = fillReserve ? reserveStarts : shed ? max - 1 : max - reserveStarts;
      for (let i = 0; i < preload; i++) {
        const graphId = fillReserve ? policy.reserve!.graphs[i]! : `sim-ordinary-${i}`;
        const runId = launchKeyOf(graphId, at, 1);
        claimLaunch(db, { runId, graphId, window: at, attempt: 1, launchKey: runId,
          graphPath: join(root, 'graphs/triggers', `${spot}.yaml`), startedAt: at, timeoutSec: policy.defaultSec, inputJson: '{}' });
        finishLaunch(db, runId, 'done', at);
      }
      if (shed && !fillReserve) supervisorStarted = (await tickTriggers(db, deps, { only: supervisor })).some(e => e.event === 'launched');
      if (kind === 'event') requestFire(db, spot, new Date(clock), 'SimKit capacity event');
      const events = await tickTriggers(db, deps, { only: spot });
      defers += events.filter(e => e.event === 'deferred' && e.detail?.includes('start_rate')).length;
      const launched = listLaunches(db).find(row => row.graphId === spot && row.startedAt === at);
      if (launched) {
        starts++;
        const goals = join(stateRoot, 'goals');
        mkdirSync(goals, { recursive: true });
        const proof = join(goals, `${spot}.json`);
        writeFileSync(proof, '{}');
        utimesSync(proof, new Date(clock), new Date(clock));
        finishLaunch(db, launched.runId, 'done', at);
      }
      recent = Math.max(recent, listLaunches(db).filter(row => row.startedAt === at).length);
      if (shed && window === 1) reflexStarted = (await tickTriggers(db, deps, { only: 'sim-reflex' })).some(e => e.event === 'launched');
      clock += 10 * minute;
    }
    const result = { starts, defers, recent, supervisorStarted, reflexStarted };
    ctx.recorder.event('trigger.capacity-starts', result);
    return result;
  } finally { db.close(); }
}

function invalidDeskReplay(ctx: SimWorldScenarioContext) {
  const root = join(ctx.universeRoot, 'desk');
  const store = liveDeskStore(root);
  const { job } = submit(store, kinds, { kind: 'pr-facts', by: 'OP', params: { ...params, policy: oldToken } }, t0 - minute);
  store.write({ ...job, status: 'running', startedAt: new Date(t0).toISOString() });
  const invalid = runJobOnce(root, job.key, () => t0);
  const measured = { failed: store.list().filter(row => row.status === 'failed').length, why: invalid?.result?.why };
  ctx.recorder.event('desk.invalid-input', measured);
  return measured;
}

function deskReplay(ctx: SimWorldScenarioContext, kind: 'core' | 'event') {
  const root = join(ctx.universeRoot, 'desk');
  const store = liveDeskStore(root);
  const now = t0 + ctx.seed * minute;
  const at = (offset: number) => new Date(now + offset * minute).toISOString();
  const accept = (pr: string, policy: string) => submit(store, kinds, {
    kind: 'pr-facts', by: 'OP', params: { ...params, pr, policy },
  }, now - 2 * minute).job;
  const legacy = accept(params.pr, oldToken);
  for (let i = 0; i < 15; i++) {
    const job = accept(String(100 + i), params.policyHash);
    store.write({ ...job, status: 'running', host: 'host-a', startedAt: at(-2) });
    finish(store, job.key, job.attempt, { rc: 0 }, now - minute);
  }
  // Inject the queued job through the same planner/claim path as the desk; only host and spawn ports are virtual.
  const { launched } = dispatchOnce(store, kinds, {
    nowMs: now, runnerHost: 'host-a', room: () => [{ host: 'host-a', free: 1 }],
    registryHosts: () => new Set(['host-a']), alive: () => true, kill: () => {}, launch: () => 2000,
  });
  if (launched.some(row => row.key === legacy.key)) runJobOnce(root, legacy.key, () => now);
  const remainder = kind === 'core' ? 147 : 29;
  for (let i = 0; i < remainder; i++) accept(String(1000 + i), params.policyHash);
  const jobs = store.list();
  const policy = parseCapacityPolicy(readFileSync(jobKindsPath(), 'utf8'));
  const demand = planScale({ jobs, kinds, policy, room: {}, rows: [], state: { lanes: {} }, nowMs: now }).lanes.find(lane => lane.lane === 'test-run');
  const measured = { failed: jobs.filter(row => row.status === 'failed').length, queued: demand?.queued,
    running: demand?.running, needSlots: demand?.needSlots,
    replaced: jobs.some(row => row.status === 'queued' && row.key !== legacy.key && prFactsJobInput(row.params)?.pr === 42) };
  ctx.recorder.event('desk.capacity-and-token', measured);
  return measured;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: scene, title: 'Ten spot capacity windows, a queue of 148 and a rail token change', async run(ctx) {
    const trigger = await triggerReplay(ctx, 'core');
    const desk = deskReplay(ctx, 'core');
    const ok = trigger.starts === 10 && trigger.defers === 0 && trigger.recent === 7 &&
      desk.queued === 148 && desk.running === 1.5 && desk.needSlots === 13.5 && desk.replaced && desk.failed === 0;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ trigger, desk }) };
  } },
  // CAPACITY-GRAPH-SHED-STARVED: the second shed window's total is full — spot takes one forced start (force_max bound) instead of a
  // deferred window the next cron window would coalesce (12-14 04:27–04:57Z), so 2 starts · 0 defers · 7 = shed.max 6 ⊕ 1 forced.
  { id: `${scene}-EDGES`, title: 'Spot can use the last shed slot, a full shed total gives it one forced start, supervisor and reflex keep their admission rules, and invalid PR facts fail', async run(ctx) {
    const trigger = await triggerReplay(ctx, 'edges');
    const desk = invalidDeskReplay(ctx);
    const ok = trigger.starts === 2 && trigger.defers === 0 && trigger.recent === 7 && trigger.supervisorStarted &&
      trigger.reflexStarted && desk.failed === 1 && desk.why === 'Invalid PR facts job inputs or missing host';
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ trigger, desk }) };
  } },
  { id: `${scene}-EVENT`, title: 'Synthetic start and desk rows traverse the registry tick and desk claim', async run(ctx) {
    const trigger = await triggerReplay(ctx, 'event');
    const desk = deskReplay(ctx, 'event');
    const ok = trigger.starts === 1 && trigger.defers === 0 && trigger.recent === 7 &&
      desk.queued === 30 && desk.running === 1.5 && desk.needSlots === 1.5 && desk.replaced && desk.failed === 0;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ trigger, desk }) };
  } },
];
