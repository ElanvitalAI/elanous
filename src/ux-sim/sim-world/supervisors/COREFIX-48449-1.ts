// COREFIX-48449-1 — Finding 1: openNow checks the prior Rx status and review verification rather than front red equality.
// Unmeasured or priority-shifted meetings must still report `prior: open <rxId>`, and only a verified Rx reports `prior: closed <rxId>`.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

interface MinuteRow { readonly red: string; readonly prescribed: string; readonly prior: string; readonly line: string }

async function runMeetings(root: string, steps: readonly { at: number; build: (now: number) => Readings }[]): Promise<{ rows: MinuteRow[]; state: CouncilState }> {
  const { policy, owners } = loadCouncil();
  mkdirSync(root, { recursive: true });
  const file = join(root, 'readings.json');
  for (const step of steps) {
    const r = step.build(step.at);
    writeFileSync(file, JSON.stringify(r));
    const io: Io = {
      readSources: async () => r,
      post: () => {},
      capacity: () => [],
      now: () => step.at,
    };
    const res = await runGraph(GRAPH, {
      input: { vars: { stateRoot: root, readingsFile: file } },
      deps: {
        root,
        runBash: async (_cmd, opts) => {
          const ctx = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
          return { exitCode: 0, stdout: JSON.stringify(await runCouncilNode(ctx, io, { policy, owners })), stderr: '' };
        },
      },
      pinChildUniverse: true,
      quiet: true,
    });
    if (res.status !== 'done') throw new Error(`graph ended with ${res.status}`);
  }
  const rows = readFileSync(join(councilHome(root), 'minutes.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as MinuteRow);
  const state = JSON.parse(readFileSync(join(councilHome(root), 'state.json'), 'utf8')) as CouncilState;
  return { rows, state };
}

function fail(reason: string, diff: unknown): SimWorldScenarioOutcome {
  return simWorldFailure(typeof diff === 'string' ? diff : JSON.stringify(diff), reason);
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // Case A: next meeting is unmeasured on claim -> Rx is still open, must report `prior: open <rxId>`
  const unmeasured = await runMeetings(join(ctx.universeRoot, 'unmeasured'), [
    { at: T0, build: now => baseReadings(now, 4) },
    { at: T0 + HOUR, build: now => ({ ...baseReadings(now, 30), fed_kpi: { ok: false, error: 'timeout' } }) },
  ]);
  const rxA = unmeasured.rows[0]!.prescribed;
  if (!rxA || unmeasured.state.rx[0]?.status !== 'open') {
    return fail('meeting 1 must open a real Rx', { rxA, status: unmeasured.state.rx[0]?.status });
  }
  if (unmeasured.rows[1]!.prior !== `prior: open ${rxA}`) {
    return fail('unmeasured next meeting falsely closed an open Rx', { prior: unmeasured.rows[1]!.prior, rxA });
  }

  // Case B: priority shifts to another red stage (review_tick_health outranks claim) -> claim Rx still open
  const shifted = await runMeetings(join(ctx.universeRoot, 'shifted'), [
    { at: T0, build: now => baseReadings(now, 4) },
    {
      at: T0 + HOUR,
      build: now => {
        const r = baseReadings(now, 4);
        Object.assign((r.doctor!.value as { metrics: Record<string, number> }).metrics, { review_tick_health: 43, review_waiting: 0, review_held_prs: 4 });
        return r;
      },
    },
    { at: T0 + 2 * HOUR, build: now => baseReadings(now, 30) },
  ]);
  const rxB = shifted.rows[0]!.prescribed;
  if (shifted.rows[1]!.red !== 'review:review_tick_health' || shifted.rows[1]!.prior !== `prior: open ${rxB}`) {
    return fail('priority shift to another red stage falsely closed an open Rx', {
      red: shifted.rows[1]!.red,
      prior: shifted.rows[1]!.prior,
      rxB,
    });
  }
  const rxB2 = shifted.rows[1]!.prescribed;
  if (shifted.rows[2]!.prior !== `prior: closed ${rxB2}` || shifted.state.rx.find(r => r.id === rxB)?.status !== 'verified') {
    return fail('verified Rx at due must report prior: closed', {
      prior: shifted.rows[2]!.prior,
      status: shifted.state.rx.find(r => r.id === rxB)?.status,
    });
  }
  ctx.recorder.event('corefix.48449-1.verified', { rxA, rxB });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48449-1',
  title: 'openNow tracks actual Rx status and review verification across unmeasured and priority-shifted meetings',
  async run(ctx) {
    try { return await scene(ctx); }
    catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error), 'COREFIX-48449-1 threw'); }
  },
}];
