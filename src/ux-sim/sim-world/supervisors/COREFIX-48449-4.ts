// COREFIX-48449-4 — Finding 4: priorResultLine returns `prior: none` on an empty ledger so the first meeting starts with `prior: none`.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import type { Readings } from '../../../kit/pipeline-council/index.js';
import { councilHome, loadCouncil, runCouncilNode, type Io } from '../../../kit/pipeline-council/node.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const GRAPH = resolve(import.meta.dir, '../../../../graphs/triggers/pipeline-council.yaml');
const T0 = Date.parse('2026-12-19T06:08:00.000Z');

function baseReadings(now: number): Readings {
  return {
    doctor: { ok: true, value: { metrics: { ready_to_claim_per_hour: 60, 'target:lands_per_hour': 50, review_tick_health: 0,
      pregate_waiting: 0, greens_per_hour: 12, 'target:greens_per_hour': 10, lands_per_hour: 55 } } },
    doctor_state: { ok: true, value: { episodes: [] } },
    fed_kpi: { ok: true, value: { aux: { workNext: 500, claims: 4 }, idleWithWorkHands: 0, stalledHolders: [] } },
    job_capacity: { ok: true, value: { last: { lanes: [{ lane: 'pregate', oldestAgeMin: 2 }] } } },
    judge: { ok: true, value: { door: {} } },
    train: { ok: true, rows: [{ at: new Date(now).toISOString(), event: 'train.done', landed: [1] }] },
    hq_receipts: { ok: true, ageMin: 5 },
  };
}

async function scene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const { policy, owners } = loadCouncil();
  const root = join(ctx.universeRoot, 'first-meeting');
  mkdirSync(root, { recursive: true });
  const r = baseReadings(T0);
  const file = join(root, 'readings.json');
  writeFileSync(file, JSON.stringify(r));
  const io: Io = { readSources: async () => r, post: () => {}, capacity: () => [], now: () => T0 };
  const res = await runGraph(GRAPH, {
    input: { vars: { stateRoot: root, readingsFile: file } },
    deps: {
      root,
      runBash: async (_cmd, opts) => {
        const ctxNode = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
        return { exitCode: 0, stdout: JSON.stringify(await runCouncilNode(ctxNode, io, { policy, owners })), stderr: '' };
      },
    },
    pinChildUniverse: true,
    quiet: true,
  });
  if (res.status !== 'done') return simWorldFailure(res.status, 'graph run failed');
  const first = JSON.parse(readFileSync(join(councilHome(root), 'minutes.jsonl'), 'utf8').trim()) as { prior: string; line: string };
  if (first.prior !== 'prior: none' || !first.line.startsWith('prior: none | ')) {
    return simWorldFailure(JSON.stringify({ prior: first.prior, line: first.line }), 'first meeting on empty ledger must start with prior: none');
  }
  ctx.recorder.event('corefix.48449-4.verified', { prior: first.prior });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48449-4',
  title: 'First meeting on an empty ledger opens with prior: none',
  async run(ctx) {
    try { return await scene(ctx); }
    catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error), 'COREFIX-48449-4 threw'); }
  },
}];
