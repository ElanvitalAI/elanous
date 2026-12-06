import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TickEvent, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic rate and exchange-rate replay, with expected fires fixed independently of the predicates.
const replay = [
  [0, 1, 1285], [10, 1, 1286], [20, 1.75, 1307], [30, 1.75, 1320],
  [60, 1.75, 1319], [70, 1.75, 1318], [80, 1.75, 1318.5], [90, 2.5, 1344],
] as const;
const predicates = {
  'market-slope': `kind: slope
          series: { json: '{stateRoot}/market.json', field: usd_krw }
          window_min: 20
          direction: rising
          min_slope_per_min: 0.8`, // Source: synthetic Fed/KRW replay, with a 22 KRW first rise across 20 minutes.
  'market-relate': `kind: relate
          source: { json: '{stateRoot}/market.json', field: fed_rate }
          target: { json: '{stateRoot}/market.json', field: usd_krw }
          edge: { from: fed, to: krw, relation: rate-shock, weight: 0.85, direction: same }
          window_min: 20
          source_min_delta: 0.5
          min_impact: 0.4
          confirm_target: true`, // Source: synthetic Fed/KRW replay, with 0.75 percentage-point hikes.
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRIG-MARKET-SLOPE-RELATE',
  title: 'Synthetic Fed/KRW shocks dispatch once per episode, live, and satisfy the trigger receipt goal',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const db = openTriggerRegistry(stateRoot);
    const t0 = Date.parse('2022-06-15T18:00:00Z');
    const minuteMs = 60_000; // Unit conversion, milliseconds per minute.
    let clock = t0;
    const now = () => new Date(clock);
    const runs: string[] = [];
    const events: TickEvent[] = [];
    const deps: TriggerTickDeps = {
      now, vars: { seatState: stateRoot, stateRoot }, probes: { ...defaultConditionProbes(), now },
      runGraph: async (decl, input, runId) => {
        runs.push(`${decl.graphId}:${(clock - t0) / minuteMs}:${input.stage}`);
        appendFileSync(join(stateRoot, `${decl.graphId}.jsonl`), `${JSON.stringify({ window: input.window })}\n`);
        return { status: 'done', runId };
      },
      postCard: async () => { throw new Error('Unexpected escalation'); },
      scheduleAction: async () => { throw new Error('Unexpected legacy schedule action'); },
    };
    try {
      for (const [id, predicate] of Object.entries(predicates)) {
        const file = `${id}.yaml`;
        writeFileSync(join(stateRoot, file), `graph_id: ${id}
loop:
  owner: SIM
  cutover_after: 0
  trigger:
    condition:
      predicate:
          ${predicate}
  goal: { kind: ledger-line, path: '{stateRoot}/${id}.jsonl', contains: '"window":"{window}"' }
`);
        registerTrigger(db, readTriggerDecl(file, stateRoot), { now: now() });
      }
      for (const [minute, fedRate, usdKrw] of replay) {
        clock = t0 + minute * minuteMs;
        const jitter = (ctx.random() - 0.5) * 0.4; // Synthetic price noise below the trigger margin.
        writeFileSync(join(stateRoot, 'market.json'), JSON.stringify({ fed_rate: fedRate, usd_krw: usdKrw + jitter }));
        events.push(...await tickTriggers(db, deps));
      }
      const expected = ['market-relate:20:live', 'market-relate:90:live', 'market-slope:20:live', 'market-slope:90:live'];
      const done = events.filter(event => event.event === 'done').length;
      const errors = events.filter(event => event.event === 'condition-error' || event.event === 'exception');
      const ok = JSON.stringify([...runs].sort()) === JSON.stringify(expected) && done === expected.length && errors.length === 0;
      ctx.recorder.event('done-when', { ok, expected, runs, done, errors });
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ expected, runs, done, errors }) };
    } finally {
      db.close();
    }
  },
}];
