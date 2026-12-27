// SIM-WORLD fed-org · FED-EVAL-CMD-E4 (0.4.7 P2):
// E4 scenarios over the existing 6-axis evaluation kit (src/kit/fleet-audit) and shipped YAML policy
// (graphs/triggers/supervisor-auditor-agent.yaml · weights 30/20/15/15/10/10 · LLM 0):
//   - FED-EVAL-SCORE: same input -> deterministic per-axis literal scores (outcome 30 · response 20 · proactive 15 ·
//     robust 15 · judgment 10 · sustain 10) + total across healthy, active-breach, watch-only, tick-error, and
//     disk-backed readFleetReading homes.
//   - FED-EVAL-MISSING: missing/unknown/unbooted axes (kpi-missing · kpi-unknown · tickAt null · all-missing ·
//     withListed fallback · uninitialized home) handled explicitly without fabricating ok/0 scores.
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  fleetPolicy,
  judgeFleet,
  ledgerTable,
  readFleetReading,
  withListed,
  type AxisScores,
  type FleetPolicy,
  type FleetReading,
} from '../../../kit/fleet-audit/index.js';
import { emptyAgentState, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
// 출처: 표준 시계 단위(1분 = 60,000ms)
const MINUTE_MS = 60_000; // not-policy: one minute in ms (scenario clock unit)
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function loadShippedFleetPolicy(): FleetPolicy {
  const doc = readGraphFile(join(REPO_ROOT, 'graphs/triggers/supervisor-auditor-agent.yaml')) as { body?: { policies?: Record<string, unknown> } };
  const policies = doc.body?.policies ?? {};
  return fleetPolicy((name) => {
    const value = policies[name];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`missing policy number: ${name}`);
    }
    return value;
  });
}

function sameAxisScores(got: AxisScores, want: AxisScores): boolean {
  return (
    got.outcome === want.outcome &&
    got.response === want.response &&
    got.proactive === want.proactive &&
    got.robust === want.robust &&
    got.judgment === want.judgment &&
    got.sustain === want.sustain &&
    got.total === want.total
  );
}

async function runFedEvalScore(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadShippedFleetPolicy();
  // Independent literal check on shipped 6-axis weights (30/20/15/15/10/10 = 100, partial 0.5).
  const wantWeights = { outcome: 30, response: 20, proactive: 15, robust: 15, judgment: 10, sustain: 10 };
  if (JSON.stringify(policy.weights) !== JSON.stringify(wantWeights) || policy.partial !== 0.5) {
    return fail('weights-mismatch', { got: policy.weights, partial: policy.partial, want: wantWeights });
  }

  // Deterministic clock shifted by seed (minutes offset never alters relative ages).
  const now = new Date(Date.UTC(2026, 11, 1, 9, 0, 0) + (ctx.seed % 12) * 5 * MINUTE_MS);
  const ago = (min: number): string => new Date(now.getTime() - min * MINUTE_MS).toISOString();
  const base = (id: string, over: Partial<FleetReading> = {}): FleetReading => ({
    id,
    l0: 'OP',
    trigger: `${id}-agent`,
    cadenceMin: 15,
    level: 'live',
    tickAt: ago(5),
    tickError: null,
    kpiState: 'ok',
    kpi: 0,
    breachSince: null,
    acted: 1,
    failed: 0,
    refused: 0,
    topRefusal: null,
    escalated: false,
    lessons: 1,
    ...over,
  });

  const extraActed = 1 + (ctx.seed % 5); // seeded variation that keeps ratio/threshold literals invariant
  const inputs: readonly FleetReading[] = [
    base('healthy-leader', { acted: 2 + extraActed, failed: 0, refused: 0, lessons: 2 }),
    base('active-breach', {
      kpiState: 'breach',
      breachSince: ago(120),
      acted: 2,
      failed: 1,
      refused: 1,
      lessons: 0,
    }),
    base('watch-only-breach', {
      kpiState: 'breach',
      breachSince: ago(120),
      acted: 0,
      failed: 0,
      refused: 2,
      escalated: false,
      lessons: 1,
    }),
    base('tick-error-idle', {
      kpiState: 'ok',
      tickError: 'upstream timeout',
      acted: 0,
      failed: 0,
      refused: 0,
      lessons: 0,
    }),
  ];

  const first = judgeFleet(inputs, policy, now);
  const second = judgeFleet(inputs, policy, now);
  if (JSON.stringify(first) !== JSON.stringify(second)) {
    return fail('non-deterministic', { first, second });
  }

  // Independent hand-calculated literal expectations for all 6 axes + total + flags.
  const expected: ReadonlyArray<{ readonly id: string; readonly flags: readonly string[]; readonly score: AxisScores }> = [
    {
      id: 'healthy-leader',
      flags: [],
      score: { outcome: 30, response: 20, proactive: 15, robust: 15, judgment: 10, sustain: 10, total: 100 },
    },
    {
      id: 'active-breach',
      flags: [],
      score: { outcome: 15, response: 20, proactive: 15, robust: 15, judgment: 5, sustain: 5, total: 75 },
    },
    {
      id: 'watch-only-breach',
      flags: ['watch-only'],
      score: { outcome: 15, response: 0, proactive: 0, robust: 15, judgment: 0, sustain: 10, total: 40 },
    },
    {
      id: 'tick-error-idle',
      flags: ['false-green'],
      score: { outcome: 30, response: 20, proactive: 7.5, robust: 7.5, judgment: 10, sustain: 5, total: 80 },
    },
  ];

  for (let i = 0; i < expected.length; i++) {
    const want = expected[i]!;
    const got = first[i]!;
    if (got.id !== want.id || JSON.stringify(got.flags) !== JSON.stringify(want.flags)) {
      return fail('flags-mismatch', { id: want.id, got: got.flags, want: want.flags });
    }
    if (!sameAxisScores(got.score, want.score)) {
      return fail('axis-score-mismatch', { id: want.id, got: got.score, want: want.score });
    }
  }

  // Disk-backed readFleetReading round-trip inside ctx.universeRoot (zero LLM calls).
  const stateRoot = join(ctx.universeRoot, `fed-eval-score-s${ctx.seed}`);
  mkdirSync(stateRoot, { recursive: true });
  const mem = fileAgentMemory(stateRoot, 'sample-agent', 'OP');
  mem.setLevel('live', 'OP', 'sim-seed');
  mem.writeState({
    ...emptyAgentState(),
    lastTickAt: now.toISOString(),
    ticks: 1,
    lastKpi: 0,
    kpiOk: true,
    kpiHistory: [{ at: now.toISOString(), v: 0 }],
  });
  const diskReading = readFleetReading(
    stateRoot,
    { id: 'sample-agent', l0: 'OP', trigger: 'sample-agent', cadenceMin: 15 },
    now,
    policy.windowMin,
  );
  if (!diskReading) return fail('disk-reading-null', stateRoot);
  const [diskVerdict] = judgeFleet([diskReading], policy, now);
  const wantDisk: AxisScores = {
    outcome: 30,
    response: 20,
    proactive: 7.5,
    robust: 15,
    judgment: 10,
    sustain: 5,
    total: 88,
  };
  if (!diskVerdict || !sameAxisScores(diskVerdict.score, wantDisk) || diskVerdict.flags.length !== 0) {
    return fail('disk-verdict-mismatch', { got: diskVerdict, want: wantDisk });
  }
  const table = ledgerTable(first, { 'healthy-leader': 95 }, now.toISOString());
  if (!table.includes('| healthy-leader | 5분 | 충족 |') || !table.includes('| 100 ↑5 | 정상 |')) {
    return fail('ledger-table-format', table);
  }

  ctx.recorder.event('fed-eval:score', {
    seed: ctx.seed,
    weights: policy.weights,
    totals: first.map((v) => ({ id: v.id, total: v.score.total, flags: v.flags })),
    diskTotal: diskVerdict.score.total,
    llmCalls: 0,
  });
  return { ok: true };
}

async function runFedEvalMissing(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadShippedFleetPolicy();
  const now = new Date(Date.UTC(2026, 11, 1, 10, 0, 0) + (ctx.seed % 12) * 5 * MINUTE_MS);
  const ago = (min: number): string => new Date(now.getTime() - min * MINUTE_MS).toISOString();
  const base = (id: string, over: Partial<FleetReading> = {}): FleetReading => ({
    id,
    l0: 'OP',
    trigger: `${id}-agent`,
    cadenceMin: 15,
    level: 'live',
    tickAt: ago(5),
    tickError: null,
    kpiState: 'ok',
    kpi: 0,
    breachSince: null,
    acted: 1,
    failed: 0,
    refused: 0,
    topRefusal: null,
    escalated: false,
    lessons: 1,
    ...over,
  });

  const missingInputs: readonly FleetReading[] = [
    base('kpi-missing-agent', { kpiState: 'missing', kpi: null }),
    base('kpi-unknown-agent', { kpiState: 'unknown', kpi: null, acted: 0, lessons: 0 }),
    base('tick-missing-agent', { tickAt: null, kpiState: 'ok' }),
    base('all-missing-agent', { tickAt: null, kpiState: 'missing', kpi: null, acted: 0, lessons: 0 }),
    withListed(base('listed-unknown-agent', { tickAt: null, kpiState: 'missing', kpi: null, acted: 0, lessons: 0 }), {
      lastTickAt: ago(4),
      kpiOk: null,
      kpisRead: 2,
    }),
    withListed(base('listed-breach-no-since', { tickAt: null, kpiState: 'missing', kpi: null, acted: 0, lessons: 0 }), {
      lastTickAt: ago(4),
      kpiOk: false,
      kpisRead: 2,
    }),
  ];

  const verdicts = judgeFleet(missingInputs, policy, now);
  const verdictsRepeat = judgeFleet(missingInputs, policy, now);
  if (JSON.stringify(verdicts) !== JSON.stringify(verdictsRepeat)) {
    return fail('missing-non-deterministic', { verdicts, verdictsRepeat });
  }

  const expected: ReadonlyArray<{
    readonly id: string;
    readonly kpiState: FleetReading['kpiState'];
    readonly flags: readonly string[];
    readonly score: AxisScores;
  }> = [
    {
      id: 'kpi-missing-agent',
      kpiState: 'missing',
      flags: ['kpi-missing'],
      score: { outcome: 15, response: 20, proactive: 15, robust: 15, judgment: 10, sustain: 10, total: 85 },
    },
    {
      id: 'kpi-unknown-agent',
      kpiState: 'unknown',
      flags: [],
      score: { outcome: 15, response: 20, proactive: 7.5, robust: 15, judgment: 10, sustain: 5, total: 73 },
    },
    {
      id: 'tick-missing-agent',
      kpiState: 'ok',
      flags: ['tick-stale', 'false-green'],
      score: { outcome: 30, response: 20, proactive: 15, robust: 0, judgment: 10, sustain: 10, total: 85 },
    },
    {
      id: 'all-missing-agent',
      kpiState: 'missing',
      flags: ['tick-stale', 'kpi-missing'],
      score: { outcome: 15, response: 20, proactive: 7.5, robust: 0, judgment: 10, sustain: 5, total: 58 },
    },
    {
      id: 'listed-unknown-agent',
      kpiState: 'unknown',
      flags: [],
      score: { outcome: 15, response: 20, proactive: 7.5, robust: 15, judgment: 10, sustain: 5, total: 73 },
    },
    {
      // breachSince stays null (never guessed -> breachMin 0 -> never falsely watch-only; response gets partial 10).
      id: 'listed-breach-no-since',
      kpiState: 'breach',
      flags: [],
      score: { outcome: 30, response: 10, proactive: 7.5, robust: 15, judgment: 10, sustain: 5, total: 78 },
    },
  ];

  for (let i = 0; i < expected.length; i++) {
    const want = expected[i]!;
    const got = verdicts[i]!;
    if (got.id !== want.id || got.kpiState !== want.kpiState || JSON.stringify(got.flags) !== JSON.stringify(want.flags)) {
      return fail('missing-state-or-flags', { id: want.id, got: { kpiState: got.kpiState, flags: got.flags }, want });
    }
    if (!sameAxisScores(got.score, want.score)) {
      return fail('missing-score-mismatch', { id: want.id, got: got.score, want: want.score });
    }
  }

  // Uninitialized agent home on disk must report missing KPI & null tick (never throws or fabricates ok).
  const emptyRoot = join(ctx.universeRoot, `fed-eval-missing-s${ctx.seed}`);
  mkdirSync(emptyRoot, { recursive: true });
  const emptyReading = readFleetReading(
    emptyRoot,
    { id: 'never-booted', l0: 'OP', trigger: null, cadenceMin: 15 },
    now,
    policy.windowMin,
  );
  if (!emptyReading || emptyReading.kpiState !== 'missing' || emptyReading.tickAt !== null) {
    return fail('empty-home-reading', emptyReading);
  }
  const [emptyVerdict] = judgeFleet([emptyReading], policy, now);
  const wantEmpty: AxisScores = { outcome: 15, response: 20, proactive: 7.5, robust: 0, judgment: 10, sustain: 5, total: 58 };
  if (
    !emptyVerdict ||
    JSON.stringify(emptyVerdict.flags) !== JSON.stringify(['tick-stale', 'kpi-missing']) ||
    !sameAxisScores(emptyVerdict.score, wantEmpty)
  ) {
    return fail('empty-home-verdict', { got: emptyVerdict, want: wantEmpty });
  }

  ctx.recorder.event('fed-eval:missing', {
    seed: ctx.seed,
    cases: verdicts.map((v) => ({ id: v.id, kpiState: v.kpiState, total: v.score.total, flags: v.flags })),
    emptyHomeTotal: emptyVerdict.score.total,
    llmCalls: 0,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FED-EVAL-SCORE',
    title: '6-axis fleet-audit scoring (30/20/15/15/10/10) over shipped policy: deterministic per-axis literals & total across healthy, breach, watch-only, error, and disk-backed homes (LLM 0)',
    run: runFedEvalScore,
  },
  {
    id: 'FED-EVAL-MISSING',
    title: '6-axis fleet-audit missing-axis handling: kpi-missing, kpi-unknown, null tick, all-missing, withListed fallback, and uninitialized disk home score deterministically without fabricating ok/0 (LLM 0)',
    run: runFedEvalMissing,
  },
];
