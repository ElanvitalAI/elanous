import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { doctorHome } from '../../../kit/bottleneck-doctor/cycle.js';
import { MINUTE } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { runDoctorKit, runDoctorNode } from '../../../kit/bottleneck-doctor/node.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { loadStageCapacity } from '../../../kit/stage-capacity/live.js';
import { situationDir } from '../../../kit/liaison/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const scene = 'BOTTLENECK-DOCTOR-RX-ROW-AND-PROBES';
const config = loadDoctor();
const at = Date.parse('2026-12-14T04:20:00Z');
const iso = (time: number) => new Date(time).toISOString();
const idle = async () => ({ idleWithWork: [], stalledHolders: [] });
const observation = (root: string) => JSON.parse(readFileSync(join(doctorHome(root), 'observations.jsonl'), 'utf8').trim());

function seed(root: string, posture: string, held: number, queued = 6, lands = 9) {
  const write = (path: string, data: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  };
  write(join(situationDir(root), 'situation.json'), JSON.stringify({ at: iso(at), awaitingPregate: queued }));
  write(join(deskRoot(root), 'last-scale.json'), JSON.stringify({
    at: iso(at), lanes: [{ lane: 'pregate', queued, action: posture, running: 7, room: 1, needSlots: -5 }],
  }));
  write(join(root, 'loops', 'throughput-controller.jsonl'),
    JSON.stringify({ at: iso(at - 30 * MINUTE), lands: 13, greens: 10 }) + '\n'
    + JSON.stringify({ at: iso(at), lands, greens: 10 }) + '\n');
  write(join(root, 'land-graph', 'train.jsonl'), '');
  write(join(root, 'land-graph', 'ledger.jsonl'), Array.from({ length: held }, (_, i) =>
    JSON.stringify({ at: iso(at), event: 'decision', action: 'refuse', pr: i + 1, cls: 'review-required' })).join('\n'));
}

type Facts = Awaited<ReturnType<typeof observe>>;

// Every probe observe() reads gets a fake here, so only the probe a case times out on purpose can fail. A probe added to observe()
// later shows up by name (unfakedProbe) instead of turning the ranked cause into another stage (12-29: four new probes made it lands_per_hour).
function fakeEveryProbe(root: string) {
  const write = (path: string, data: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  };
  const decideTick = config.policy.land_stage?.decide_tick;
  // not-policy: one fast decide well inside its budget, nothing deferred
  if (decideTick) write(join(root, decideTick), JSON.stringify({ at: iso(at), phases: { decideMs: 1200 }, budget: { deferredDecides: 0, decideLimitSec: 60 } }));
  const kind = loadStageCapacity().sources.pregateKind;
  const done = (key: string, time: number) => [
    { at: iso(time - MINUTE), kind, ev: 'submitted', key, by: 'sim' }, { at: iso(time), kind, ev: 'done', key, rc: 0 }];
  // not-policy: one old row so the window is whole, and enough recent green pregates to pass the sample floor
  const rows = [...done('old', at - 7 * 60 * MINUTE), ...Array.from({ length: 6 }, (_, i) => done('k' + i, at - (i + 1) * 5 * MINUTE)).flat()];
  write(join(root, 'gate-desk', 'events.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  // git_lands read the real checkout's history for 2026-12-14, so the cause followed whatever landed that hour and today's target.
  // The fake main carries the landing target plus two inside the land window.
  const windowMin = config.policy.land_stage?.window_min ?? 60; // not-policy: observe()'s own default window
  const landCount = Math.ceil(config.targets.landsPerHour * windowMin / 60) + 2; // not-policy: comfortably above the target
  const gitLog = () => ({ status: 0, stdout: Array.from({ length: landCount }, (_, i) =>
    [iso(at - (i + 1) * MINUTE), (i + 1).toString(16).padStart(40, '0'), 'sim land (#' + (90000 + i) + ')', ''].join('\0') + '\0').join('') });
  return {
    gitLog,
    world: () => ({ ok: true as const, at: iso(at), rows: [{ kind: 'host', id: 'sim-host', facts: { ratio: 0.3 } }] as never }), // not-policy: a lightly loaded host
    hqLoad: () => 0.2, // not-policy: a quiet headquarters
  };
}

function unfakedProbe(row: { probe_trouble?: { failed?: string[] } }, onPurpose: readonly string[]): SimWorldScenarioOutcome | null {
  const missing = (row.probe_trouble?.failed ?? []).filter(name => !onPurpose.includes(name));
  const said = 'probe ' + missing.join(', ') + ' has no fake in this scene';
  return missing.length ? { ok: false, reason: said, diff: said + ': ' + JSON.stringify(row.probe_trouble) } : null;
}

async function tick(root: string, facts: Facts) {
  const input = { vars: { stateRoot: root } };
  const rank = await runDoctorKit('rank', { facts }, root);
  const judged = await runDoctorNode({ nodeInput: { operation: 'judge' }, input, outputs: { observe: { facts }, rank: rank.result ? { result: rank.result } : undefined } });
  await runDoctorNode({ nodeInput: { operation: 'act' }, input, outputs: {
    observe: { facts }, judge: { candidate: judged.candidate, draft: judged.draft ?? null },
  } });
  return observation(root);
}

function check(ctx: SimWorldScenarioContext, actual: Record<string, unknown>, expected: Record<string, unknown>): SimWorldScenarioOutcome {
  ctx.recorder.event('doctor-rx-probes', actual);
  return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
    : { ok: false, reason: 'Doctor observation or prescription differed', diff: JSON.stringify({ actual, expected }) };
}

const scenarios: readonly SimWorldScenario[] = [
  {
    id: scene,
    title: 'Measured landing impact wins and a successful idle reading is reused',
    async run(ctx) {
      const root = ctx.universeRoot;
      seed(root, 'over', 20);
      const env = { ...process.env, LAND_TRAIN_QUEUE: '' };
      const jobKindZeroSuccess = async () => [];
      const facts = await observe(root, at, config, { idle, jobKindZeroSuccess, env });
      const row = await tick(root, facts);
      const backedUp = join(root, 'backed-up-pregate');
      seed(backedUp, 'over', 20, 100);
      const backlog = await observe(backedUp, at, config, { idle, env });
      // Inject the red review observation at the tick boundary.
      const competing = await tick(backedUp, { ...backlog, metrics: { ...backlog.metrics, review_tick_health: 1 } });
      let calls = 0;
      let zeroCalls = 0;
      const cached = await observe(root, at + MINUTE, config, { env, idle: async () => { calls++; return null; },
        jobKindZeroSuccess: async () => { zeroCalls++; return []; } });
      return check(ctx, { outcome: row.outcome, cause: row.cause, signal: row.rx?.signal, owner: row.rx?.owner,
        deliveredTo: row.rx?.delivered_to, competingSignal: competing.rx?.signal,
        deadline: row.rx?.deadline_at, reading: row.rx?.evidence?.reading, impact: row.cause_reason?.includes('recent rate drop=4/h'),
        cacheAt: cached.probes?.idle.cached_at, idle: cached.metrics.idle_with_work, calls,
        zeroCacheAt: cached.probes?.job_kind_zero_success.cached_at, zero: cached.metrics.job_kind_zero_success, zeroCalls }, {
        outcome: 'prescribed', cause: 'review-hold', signal: 'review_held_prs', owner: 'REVIEW-LOOP',
        deliveredTo: 'RUN-DOCTOR', competingSignal: 'pregate_waiting',
        deadline: '2026-12-14T04:50:00.000Z', reading: 20, impact: true,
        cacheAt: '2026-12-14T04:20:00.000Z', idle: 0, calls: 0,
        zeroCacheAt: '2026-12-14T04:20:00.000Z', zero: 0, zeroCalls: 0,
      });
    },
  },
  {
    id: `${scene}-EDGES`,
    title: 'A steady desk preserves the lone red and a timed-out probe leaves the other readings available',
    async run(ctx) {
      const root = ctx.universeRoot;
      seed(root, 'steady', 0, 26, 52);
      // Virtual slow source never settles. Use a short injected policy so the scene can prove the tick returns.
      const bounded = { ...config, policy: { ...config.policy, probe_limits: {
        ...config.policy.probe_limits, idle: { timeout_ms: 5, ttl_min: 1 }, // 근거: R-TST36 · test-only timer turn and one-minute cache window
      } } };
      const facts = await observe(root, at, bounded, { ...fakeEveryProbe(root), idle: () => new Promise(() => {}),
        jobKindZeroSuccess: async () => [], env: { ...process.env, LAND_TRAIN_QUEUE: '' } });
      const rank = await runDoctorKit('rank', { facts }, root);
      const input = { vars: { stateRoot: root } };
      await runDoctorNode({ nodeInput: { operation: 'act' }, input, outputs: {
        observe: { facts }, rank: rank.result ? { result: rank.result } : undefined,
        judge: { candidate: rank.result?.candidates[0], draft: null },
      } });
      const row = observation(root);

      const zeroRoot = join(root, 'zero-timeout');
      seed(zeroRoot, 'steady', 20);
      const zeroBounded = { ...config, policy: { ...config.policy, probe_limits: {
        ...config.policy.probe_limits, job_kind_zero_success: { timeout_ms: 5, ttl_min: 1 }, // test-only timeout
      } } };
      const zeroFacts = await observe(zeroRoot, at, zeroBounded, { ...fakeEveryProbe(zeroRoot), idle,
        jobKindZeroSuccess: () => new Promise(() => {}), env: { ...process.env, LAND_TRAIN_QUEUE: '' } });
      const zeroRow = await tick(zeroRoot, zeroFacts);

      const noDraftRoot = join(root, 'no-draft');
      seed(noDraftRoot, 'steady', 20);
      const red = await observe(noDraftRoot, at, config, { ...fakeEveryProbe(noDraftRoot), idle, jobKindZeroSuccess: async () => [],
        env: { ...process.env, LAND_TRAIN_QUEUE: '' } });
      const redRank = await runDoctorKit('rank', { facts: red }, noDraftRoot);
      await runDoctorNode({ nodeInput: { operation: 'act' }, input: { vars: { stateRoot: noDraftRoot } }, outputs: {
        observe: { facts: red }, judge: { candidate: redRank.result?.candidates[0], draft: null },
      } });
      const noDraft = observation(noDraftRoot);
      const unfaked = unfakedProbe(row, ['idle']) ?? unfakedProbe(zeroRow, ['job_kind_zero_success']) ?? unfakedProbe(noDraft, []);
      if (unfaked) return unfaked;
      return check(ctx, { noDraft: [noDraft.cause, noDraft.outcome, 'rx' in noDraft], cause: row.cause, outcome: row.outcome, steadyReason: row.cause_reason?.includes('desk steady'), hasRx: 'rx' in row, idle: row.metrics.idle_with_work,
        failed: row.probe_trouble?.failed, other: row.metrics.job_kind_zero_success,
        zeroFailure: zeroRow.probe_trouble?.failed, zeroReading: zeroRow.metrics.job_kind_zero_success,
        idleReading: zeroRow.metrics.idle_with_work, zeroOutcome: zeroRow.outcome }, {
        noDraft: ['review-hold', 'ownerless', false], cause: 'pregate_waiting', outcome: 'non-binding', steadyReason: true, hasRx: false, idle: null, failed: ['idle'], other: 0,
        zeroFailure: ['job_kind_zero_success'], zeroReading: null, idleReading: 0, zeroOutcome: 'prescribed',
      });
    },
  },
  {
    id: `${scene}-EVENT`,
    title: 'Synthetic desk and landing ledgers drive a review prescription through the doctor tick',
    async run(ctx) {
      const root = ctx.universeRoot;
      seed(root, 'steady', 20);
      const facts = await observe(root, at, config, { idle, env: { ...process.env, LAND_TRAIN_QUEUE: '' } });
      const row = await tick(root, facts);
      return check(ctx, { pregate: row.metrics.pregate_waiting, steady: row.metrics.pregate_desk_steady,
        room: row.metrics.pregate_desk_room, need: row.metrics.pregate_desk_need, held: row.metrics.review_held_prs,
        outcome: row.outcome, cause: row.cause, owner: row.rx?.owner, deadline: row.rx?.deadline_at,
        action: typeof row.rx?.action === 'string' && row.rx.action.includes('Review holds the land door'),
        steadyReason: row.cause_reason?.includes('pregate 는 desk steady · 영향 작음') }, {
        pregate: 6, steady: 1, room: 1, need: -5, held: 20, outcome: 'prescribed', cause: 'review-hold',
        owner: 'REVIEW-LOOP', deadline: '2026-12-14T04:50:00.000Z', action: true, steadyReason: true,
      });
    },
  },
];

// The cell-specific SimKit invocation filters by the base id, so run all three
// contract cases there as well as exposing the individually addressable rows.
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { ...scenarios[0]!, async run(ctx) {
    for (const [i, scenario] of scenarios.entries()) {
      const outcome = await scenario.run({ ...ctx, universeRoot: join(ctx.universeRoot, `case-${i}`) });
      if (!outcome.ok) return { ...outcome, reason: `${scenario.id}: ${outcome.reason ?? 'failed'}` };
    }
    return { ok: true };
  } },
  ...scenarios.slice(1),
];
