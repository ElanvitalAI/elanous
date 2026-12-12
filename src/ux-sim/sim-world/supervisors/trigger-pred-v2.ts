// SIM-WORLD supervisors · TRIGGER-PREDICATES-V2 (0.4.3 P1 · 내부 문서 `GRAPH-SCHEDULER`).
// Runs the REAL trigger registry (temp sqlite · real conditionStep · real edge dedupe · real cooldown · real goal check)
// over:
//   - TRIG-FORECAST-GH-BUDGET: shipped graphs/triggers/gh-budget-forecast.yaml (C forecast exhaustion on gh API budget)
//   - TRIG-PRED-V2-DEFG: structured predicates D idle-capacity, E slope, F relate-changed, G presence + YAML aliases
// Literal expectations (independent of product constants) · LLM 0 · no ssh · no mail outside the universe.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parsePredicate, type ConditionProbes, type Predicate } from '../../../loops/trigger-conditions.js';
import {
  openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers,
  type TickEvent, type TriggerDecl, type TriggerTickDeps,
} from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const t0 = Date.parse('2026-11-29T15:00:00Z'); // 2026-11-30 00:00 KST (inside sleep window)
const minuteMs = 60_000; // 출처: 내부 문서 `GRAPH-SCHEDULER` (scenario clock unit)
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});
const iso = (m: number) => new Date(t0 + m * minuteMs).toISOString();

function createWorld(ctx: Pick<SimWorldScenarioContext, 'universeRoot'>, start = t0) {
  const stateRoot = join(ctx.universeRoot, 'state');
  const seatState = join(ctx.universeRoot, 'seat-state');
  mkdirSync(seatState, { recursive: true });
  const db = openTriggerRegistry(stateRoot);
  let clock = start;
  const lines = new Map<string, string[]>();
  const json = new Map<string, unknown>();
  const mtimes = new Map<string, number>();
  const runs: Array<{ graphId: string; minute: number; reason: string; stage: string }> = [];
  const events: TickEvent[] = [];
  const pathOf = (rel: string) => join(stateRoot, rel);

  const probes: ConditionProbes = {
    now: () => new Date(clock),
    watch: async () => null,
    mtimeMs: p => mtimes.get(p) ?? null,
    readJson: p => json.get(p),
    readLines: p => lines.get(p) ?? [],
    cells: async () => [],
    idleSeats: async () => [],
    landedCount: async () => 0,
    handsUpCount: async () => 0,
    publishedVersions: async () => [],
    installedVersion: async () => null,
  };
  const deps: TriggerTickDeps = {
    now: () => new Date(clock),
    vars: { seatState, stateRoot },
    probes,
    runGraph: async (d, input, runId) => {
      runs.push({ graphId: d.graphId, minute: (clock - start) / minuteMs, reason: input.reason ?? '', stage: input.stage });
      const goal = d.goal.path.replaceAll('{stateRoot}', stateRoot);
      mkdirSync(join(goal, '..'), { recursive: true });
      appendFileSync(goal, `${JSON.stringify({ window: input.window, graph: d.graphId, posted: input.stage === 'live' })}\n`);
      return { status: 'done', runId };
    },
    postCard: async () => 'card-none',
    scheduleAction: async () => {},
  };
  const tickAt = async (m: number) => {
    clock = start + m * minuteMs;
    events.push(...await tickTriggers(db, deps));
  };
  const tickRange = async (fromMin: number, toMin: number, step: (m: number) => void = () => {}) => {
    for (let m = fromMin; m <= toMin; m += 2) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (2-min registry tick)
      step(m);
      await tickAt(m);
    }
  };
  return { db, stateRoot, seatState, pathOf, lines, json, mtimes, runs, events, tickAt, tickRange, close: () => db.close() };
}

function makeDecl(graphId: string, predicate: Predicate, cooldownMin: number): TriggerDecl {
  return {
    graphId,
    file: 'graphs/triggers/sim-v2.yaml',
    owner: 'SIM-OWNER',
    condition: { predicate, cooldownMin, onMaxWait: 'fire' },
    goal: { kind: 'ledger-line', path: '{stateRoot}/receipts.jsonl', contains: '"window":"{window}"' },
    goalDeadlineMin: 5, // 출처: 내부 문서 `GRAPH-SCHEDULER`
    maxAttempts: 2, // 출처: 내부 문서 `GRAPH-SCHEDULER`
    backoffSec: [60], // 출처: 내부 문서 `GRAPH-SCHEDULER`
    cutoverAfter: 0, // 출처: 내부 문서 `GRAPH-SCHEDULER` (live by default)
    staleAfterMin: 30, // 출처: 내부 문서 `GRAPH-SCHEDULER`
  };
}

async function runForecastGhBudget(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = createWorld(ctx);
  try {
    const d = readTriggerDecl(join('graphs', 'triggers', 'gh-budget-forecast.yaml'), repo);
    registerTrigger(w.db, d, { now: new Date(t0) });
    const usageFile = w.pathOf('gh-governor/usage.json');
    const jitter = Math.floor(ctx.random() * 5) * 10; // 출처: 내부 문서 `GRAPH-SCHEDULER` (seeded baseline noise)

    // 0..4: unmeasured (file missing) -> 0 fires
    // 6..12: slow steady burn (+10/min -> >440m remaining) -> 0 fires
    // 14: sudden rapid burn to 2600 (+1020/min -> remaining ~2.35m <= 20m) -> fires ONCE at 14
    // 16..20: continues rising -> same episode, deduped
    // 22..46: quota resets to 100 and stays flat -> episode clears
    // 48: new rapid burn to 2700 (+1300/min -> remaining ~1.77m <= 20m) -> fires 2nd time at 48 (after 30m cooldown)
    await w.tickRange(0, 52, m => {
      if (m < 6) return;
      if (m === 6) w.json.set(usageFile, { used: 500 + jitter }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      else if (m === 8) w.json.set(usageFile, { used: 520 + jitter }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      else if (m === 10) w.json.set(usageFile, { used: 540 + jitter }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      else if (m === 12) w.json.set(usageFile, { used: 560 + jitter }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      else if (m === 14) w.json.set(usageFile, { used: 2600 }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      else if (m === 16) w.json.set(usageFile, { used: 2800 }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      else if (m === 18) w.json.set(usageFile, { used: 3000 }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      else if (m === 20) w.json.set(usageFile, { used: 3200 }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      else if (m >= 22 && m <= 46) w.json.set(usageFile, { used: 100 }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      else if (m === 48) w.json.set(usageFile, { used: 2700 }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      else if (m >= 50) w.json.set(usageFile, { used: 2900 }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
    });

    const firedMins = w.runs.map(r => r.minute);
    const marker = (d.legacy as { path: string }).path.replace('{seatState}', w.seatState);
    ctx.recorder.event('trig-v2:forecast-gh-budget', { firedMins, stages: w.runs.map(r => r.stage) });
    if (JSON.stringify(firedMins) !== '[14,48]') return fail('forecast-fire-minutes', firedMins);
    if (JSON.stringify(w.runs.map(r => r.stage)) !== '["live","live"]') return fail('forecast-stages', w.runs);
    if (!existsSync(marker)) return fail('forecast-cutover-marker-missing', marker);
    const receipt = readFileSync(join(w.stateRoot, 'loops', 'absent-mismatch.jsonl'), 'utf8');
    if (!receipt.includes(`"window":"${iso(14)}"`) || !receipt.includes(`"window":"${iso(48)}"`)) {
      return fail('forecast-receipt-missing', receipt);
    }
    return { ok: true };
  } finally {
    w.close();
  }
}

async function runPredV2Defg(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const w = createWorld(ctx);
  try {
    // Register D (idle-capacity), E (slope), F (relate-changed), G (presence), plus alias check (expected-missing / disagree).
    registerTrigger(w.db, makeDecl('sim-v2-idle-cap', parsePredicate({
      kind: 'idle-capacity',
      name: 'pool',
      load: { json: '{stateRoot}/pool.json', field: 'load' },
      max_load: 0.5, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      queue: { json: '{stateRoot}/pool.json', field: 'queue' },
      min_queue: 3, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      for: 2, // 출처: 내부 문서 `GRAPH-SCHEDULER`
    }), 10), { now: new Date(t0) }); // 출처: 내부 문서 `GRAPH-SCHEDULER`

    registerTrigger(w.db, makeDecl('sim-v2-slope', parsePredicate({
      kind: 'slope',
      name: 'red-rate',
      series: { json: '{stateRoot}/red.json', field: 'count' },
      direction: 'up',
      threshold: 2, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      max_gap_min: 10, // 출처: 내부 문서 `GRAPH-SCHEDULER`
    }), 10), { now: new Date(t0) }); // 출처: 내부 문서 `GRAPH-SCHEDULER`

    const relateId = 'sim-v2-relate';
    registerTrigger(w.db, makeDecl(relateId, parsePredicate({
      kind: 'relate-changed',
      name: 'cadence',
      sources: [{ json: '{stateRoot}/cadence.json', field: 'rev' }],
      dependents: ['release-rocket', 'release-graph'],
    }), 0), { now: new Date(t0) }); // 출처: 내부 문서 `GRAPH-SCHEDULER`

    registerTrigger(w.db, makeDecl('sim-v2-presence', parsePredicate({
      kind: 'presence',
      name: 'owner',
      source: { json: '{stateRoot}/owner.json', field: 'lastActiveAt' },
      active_within_min: 20, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      sleep_hours_kst: [23, 7], // 출처: 내부 문서 `GRAPH-SCHEDULER`
      expect: 'sleeping',
    }), 10), { now: new Date(t0) }); // 출처: 내부 문서 `GRAPH-SCHEDULER`

    // Verify aliases parse cleanly into absent & mismatch.
    const aliasA = parsePredicate({ kind: 'expected-missing', within_min: 10, source: { file: '{stateRoot}/hb.json' } }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
    const aliasB = parsePredicate({ kind: 'disagree', a: { json: '{stateRoot}/x.json', field: 'a' }, b: { json: '{stateRoot}/x.json', field: 'b' } });
    if (aliasA.kind !== 'absent' || aliasB.kind !== 'mismatch') {
      return fail('alias-kind-mismatch', { aliasA: aliasA.kind, aliasB: aliasB.kind });
    }

    const poolFile = w.pathOf('pool.json');
    const redFile = w.pathOf('red.json');
    const cadenceFile = w.pathOf('cadence.json');
    const ownerFile = w.pathOf('owner.json');
    const noise = Math.floor(ctx.random() * 3); // 출처: 내부 문서 `GRAPH-SCHEDULER`

    // Timeline (t0 = 00:00 KST):
    // - pool: busy (load 0.9) at 0..4, idle+queue (load 0.2, queue 4+noise) at 6..12 -> fires once at 8 (streak 2/2)
    // - red: 10 at 0..8, jumps +6 in 2m (rate 3/min) at 10 -> fires once at 10, flat at 12..24
    // - cadence: rev=1 at 0..12, rev=2 at 14..24 -> fires once at 14
    // - owner: lastActiveAt = t0 at 0..24 -> active until m=20, transitions to sleeping at m=22 -> fires once at 22
    await w.tickRange(0, 26, m => {
      w.json.set(poolFile, m < 6 ? { load: 0.9, queue: 5 } : { load: 0.2, queue: 4 + noise }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      w.json.set(redFile, { count: m < 10 ? 10 : 16 }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      w.json.set(cadenceFile, { rev: m < 14 ? 1 : 2 }); // 출처: 내부 문서 `GRAPH-SCHEDULER`
      w.json.set(ownerFile, { lastActiveAt: iso(0) });
    });

    const byGraph = (id: string) => w.runs.filter(r => r.graphId === id).map(r => r.minute);
    const summary = {
      idleCap: byGraph('sim-v2-idle-cap'),
      slope: byGraph('sim-v2-slope'),
      relate: byGraph(relateId),
      presence: byGraph('sim-v2-presence'),
    };
    ctx.recorder.event('trig-v2:defg', summary);
    if (JSON.stringify(summary) !== JSON.stringify({ idleCap: [8], slope: [10], relate: [14], presence: [22] })) {
      return fail('defg-fire-minutes', summary);
    }
    const relateRun = w.runs.find(r => r.graphId === relateId)!;
    if (!relateRun.reason.includes('release-rocket, release-graph')) {
      return fail('relate-dependents-missing', relateRun.reason);
    }
    return { ok: true };
  } finally {
    w.close();
  }
}

/** One replay bar of the market fixture: `minute` after the replay start, source indicator and target price. */
export interface MarketReplayBar { readonly minute: number; readonly source: number; readonly target: number }
export interface MarketReplayResult {
  readonly slopeFires: string[];
  readonly relateFires: string[];
  /** Registry `reason` of each relate fire (the predicate evidence line) — the observation face of the scene. */
  readonly relateReasons: string[];
}

/**
 * TRIGGER-PRED-SLOPE-RELATE: replays a market fixture through the REAL registry with the rolling-window `slope` (E) on the
 * target series and the relational edge-shock `relate` (F) from source to target, one registry tick per bar. `noise` adds
 * seeded microstructure jitter to the target. Returns the ISO instant of every fire per predicate.
 */
export async function runMarketShockReplay(
  universeRoot: string,
  startIso: string,
  bars: readonly MarketReplayBar[],
  decl: { readonly slope: unknown; readonly relate: unknown },
  noise: () => number,
): Promise<MarketReplayResult> {
  const start = Date.parse(startIso);
  const w = createWorld({ universeRoot }, start);
  try {
    const marketFile = w.pathOf('market.json');
    const withSeries = (raw: unknown, keys: readonly string[]) => {
      const out = { ...(raw as Record<string, unknown>) };
      for (const k of keys) out[k] = { json: marketFile, field: k === 'source' ? 'source' : 'target' };
      return out;
    };
    const slopeId = 'market-slope';
    const relateId = 'market-relate';
    registerTrigger(w.db, makeDecl(slopeId, parsePredicate(withSeries(decl.slope, ['series']), 'market.slope'), 0), { now: new Date(start) });
    registerTrigger(w.db, makeDecl(relateId, parsePredicate(withSeries(decl.relate, ['source', 'target']), 'market.relate'), 0), { now: new Date(start) });
    for (const bar of bars) {
      w.json.set(marketFile, { source: bar.source, target: bar.target + noise() });
      await w.tickAt(bar.minute);
    }
    const byGraph = (id: string) => w.runs.filter(r => r.graphId === id);
    const at = (id: string) => byGraph(id).map(r => new Date(start + r.minute * minuteMs).toISOString());
    return {
      slopeFires: at(slopeId),
      relateFires: at(relateId),
      relateReasons: byGraph(relateId).map(r => r.reason),
    };
  } finally {
    w.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRIG-FORECAST-GH-BUDGET',
    title: 'forecast: shipped gh-budget-forecast.yaml — unmeasured/steady silent, rising burn inside 20m horizon fires once per episode, quota reset re-arms',
    run: runForecastGhBudget,
  },
  {
    id: 'TRIG-PRED-V2-DEFG',
    title: 'trigger predicates v2 (D idle-capacity · E slope · F relate-changed · G presence · expected-missing/disagree aliases) fire once per edge on real registry',
    run: runPredV2Defg,
  },
];
