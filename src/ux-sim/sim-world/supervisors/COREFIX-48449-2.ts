// COREFIX-48449-2 — Finding 2: minutes connects chair decisions to the real prescription path and tracks the real Rx ID.
// Never emits a fake `chair:<stage>:<signal>` prescribed value.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import type { CouncilState, Readings } from '../../../kit/pipeline-council/index.js';
import { councilHome, loadCouncil, runCouncilNode, type Io } from '../../../kit/pipeline-council/node.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const GRAPH = resolve(import.meta.dir, '../../../../graphs/triggers/pipeline-council.yaml');
const T0 = Date.parse('2026-12-19T06:08:00.000Z');
const HOUR = 3_600_000;

function baseReadings(now: number, claims: number): Readings {
  return {
    doctor: { ok: true, value: { metrics: { ready_to_claim_per_hour: 60, 'target:lands_per_hour': 50, review_tick_health: 0,
      pregate_waiting: 0, greens_per_hour: 12, 'target:greens_per_hour': 10, lands_per_hour: 55 } } },
    doctor_state: { ok: true, value: { episodes: [] } },
    fed_kpi: { ok: true, value: { aux: { workNext: 500, claims }, idleWithWorkHands: 0, stalledHolders: [] } },
    job_capacity: { ok: true, value: { last: { lanes: [{ lane: 'pregate', oldestAgeMin: 2 }] } } },
    judge: { ok: true, value: { door: {} } },
    train: { ok: true, rows: [{ at: new Date(now).toISOString(), event: 'train.done', landed: [1] }] },
    hq_receipts: { ok: true, ageMin: 5 },
  };
}

interface MinuteRow { readonly red: string; readonly prescribed: string; readonly decision_kind: string; readonly prior: string; readonly verified: string[] }

function fail(reason: string, diff: unknown): SimWorldScenarioOutcome {
  return simWorldFailure(typeof diff === 'string' ? diff : JSON.stringify(diff), reason);
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { policy, owners } = loadCouncil();

  // Case A: real graph consecutive meetings — meeting 1 opens rx1, meeting 2 (chair decision) tracks rx1 (never chair:...)
  const rootA = join(ctx.universeRoot, 'real-graph');
  mkdirSync(rootA, { recursive: true });
  const fileA = join(rootA, 'readings.json');
  for (let h = 0; h < 2; h++) {
    const now = T0 + h * HOUR;
    const r = baseReadings(now, 4);
    writeFileSync(fileA, JSON.stringify(r));
    const io: Io = { readSources: async () => r, post: () => {}, capacity: () => [], now: () => now };
    const res = await runGraph(GRAPH, {
      input: { vars: { stateRoot: rootA, readingsFile: fileA } },
      deps: {
        root: rootA,
        runBash: async (_cmd, opts) => {
          const ctxNode = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
          return { exitCode: 0, stdout: JSON.stringify(await runCouncilNode(ctxNode, io, { policy, owners })), stderr: '' };
        },
      },
      pinChildUniverse: true,
      quiet: true,
    });
    if (res.status !== 'done') return fail('Case A graph failed', res.status);
  }
  const rowsA = readFileSync(join(councilHome(rootA), 'minutes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as MinuteRow);
  if (!rowsA[0]!.prescribed || rowsA[1]!.decision_kind !== 'decided' || rowsA[1]!.prescribed !== rowsA[0]!.prescribed || rowsA[1]!.prescribed.startsWith('chair:')) {
    return fail('Case A: meeting 2 must track the real Rx ID instead of a fake chair: string', { m1: rowsA[0]!.prescribed, m2: rowsA[1]!.prescribed });
  }

  // Case B: no prior Rx was opened before chair decides -> minutes opens a real Rx, appends rx.jsonl, posts to owner, and next meeting verifies it
  const rootB = join(ctx.universeRoot, 'chair-opens-rx');
  mkdirSync(rootB, { recursive: true });
  const posts: { to: string; key: string; intent: string }[] = [];
  let clock = T0;
  const ioB: Io = {
    readSources: async () => baseReadings(clock, clock >= T0 + 2 * HOUR ? 30 : 4),
    post: (_r, key, to, _body, intent) => { posts.push({ to, key, intent }); },
    capacity: () => [],
    now: () => clock,
  };
  for (const [h, ops] of [[0, ['gather', 'minutes']], [1, ['gather', 'minutes']], [2, ['gather', 'review', 'minutes']]] as const) {
    clock = T0 + h * HOUR;
    const outputs: Record<string, Record<string, unknown>> = {};
    for (const operation of ops) {
      outputs[operation] = await runCouncilNode({ nodeInput: { operation }, input: { vars: { stateRoot: rootB } }, outputs }, ioB, { policy, owners }) as Record<string, unknown>;
    }
  }
  const rowsB = readFileSync(join(councilHome(rootB), 'minutes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as MinuteRow);
  const decidedRow = rowsB[1]!;
  if (!decidedRow.prescribed || decidedRow.prescribed.startsWith('chair:')) {
    return fail('Case B: chair decision must open and record a real Rx ID', decidedRow);
  }
  const stateB = JSON.parse(readFileSync(join(councilHome(rootB), 'state.json'), 'utf8')) as CouncilState;
  const rxB = stateB.rx.find(r => r.id === decidedRow.prescribed);
  if (!rxB || rxB.status !== 'verified') {
    return fail('Case B: chair-opened Rx must be stored in state.json and verified at the next meeting', { prescribed: decidedRow.prescribed, rxB });
  }
  if (!existsSync(join(councilHome(rootB), 'rx.jsonl')) || !readFileSync(join(councilHome(rootB), 'rx.jsonl'), 'utf8').includes(decidedRow.prescribed)) {
    return fail('Case B: chair-opened Rx must be appended to rx.jsonl', decidedRow.prescribed);
  }
  if (!posts.some(p => p.to === 'DSP' && p.intent === 'request' && p.key === `council:rx:${decidedRow.prescribed}`)) {
    return fail('Case B: chair-opened Rx must post request mail to owner', posts);
  }
  if (rowsB[2]!.prior !== `prior: closed ${decidedRow.prescribed}` || !rowsB[2]!.verified.includes(decidedRow.prescribed)) {
    return fail('Case B: meeting 3 must report the chair-opened Rx as verified/closed', rowsB[2]);
  }
  ctx.recorder.event('corefix.48449-2.verified', { rxA: rowsA[0]!.prescribed, rxB: decidedRow.prescribed });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48449-2',
  title: 'Chair decisions connect to the real prescription path and track real Rx IDs',
  async run(ctx) {
    try { return await scene(ctx); }
    catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error), 'COREFIX-48449-2 threw'); }
  },
}];
