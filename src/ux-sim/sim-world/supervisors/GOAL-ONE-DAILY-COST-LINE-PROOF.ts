// ONE-DAILY-COST-LINE — 12-22 20:01: the day's cost was $107.4 with $200 approved, and the roster opened «over the daily cap» against a $30
// proposal of its own. Real: the report node, the spot policy, the ops-value ledger. Stand-in: the incident door and the clock.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { resRoot } from '../../../res-graphs/burst.js';
import { runNode } from '../../../res-graphs/res-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-DAILY-COST-LINE-PROOF',
  title: 'The day is judged by the approved cap: a notice before it, an incident past it',
  async run(ctx) {
    const seatState = join(ctx.universeRoot, 'seat-state'), root = resRoot(seatState), stateRoot = join(ctx.universeRoot, 'state');
    const graphId = (parseYaml(readFileSync(resolve(import.meta.dir, '../../../../graphs/triggers/vm-roster.yaml'), 'utf8')) as { graph_id: string }).graph_id;
    mkdirSync(join(root, 'vm-roster'), { recursive: true });
    const cap = async (usd: number) => ok((await setOpsValue({ key: 'guardian-spot-workers.yaml#budget.stage_daily_cap_usd', value: usd, by: 'DIRECTOR', why: 'CEO «synthetic»' }, { stateRoot })).ok);
    const open = new Set<string>();
    const spend = (usd: number, at = '2026-12-22T11:01:00.000Z', stage = 'live') => {
      const now = new Date(at);   // one ten-minute sample carries the whole day's cost
      writeFileSync(join(root, 'vm-roster', 'samples.jsonl'), JSON.stringify({ ts: now.toISOString(), host: 'worker', hourlyUsd: usd * 6 }) + '\n');   // not-policy: unit conversion
      runNode('roster-report', { graphId, runId: ctx.scenarioId, input: { stage, vars: { seatState, stateRoot } }, nodeInput: { root } }, { now: () => now,
        incident: { raise: (i: { key: string }) => { open.add(i.key); return 'raised'; }, resolve: (key: string) => { open.delete(key); return 'resolved'; } } });
      return [...open].sort();
    };
    const near = 'vm-roster-cap-near:2026-12-22', over = 'vm-roster-cap:2026-12-22';
    await cap(200);   // not-policy: the approved day
    // C1 the day of 12-22 is quiet · C2 80 % is a notice, not an incident · C3 past the cap is the incident, and the notice closes
    const quiet = spend(107.4), below = spend(159), notice = spend(161), past = spend(201);   // not-policy: fixture
    ctx.recorder.event('day', { quiet, below, notice, past });
    deepStrictEqual([quiet, below, notice, past], [[], [], [near], [over]]);
    // E1 exactly the cap is not past it · E2 a lower approved cap moves both lines · E3 the next day starts clean and closes the old notice · E4 a rehearsal opens nothing
    open.clear(); const exact = spend(200); open.clear();   // not-policy: fixture
    await cap(100); const lower = [spend(85), spend(107.4)];   // not-policy: fixture
    open.clear(); spend(85); const next = spend(20, '2026-12-22T15:10:00.000Z');   // not-policy: fixture
    // E5 three days without a report: the notice left open on the 22nd closes on the first one after
    const left = spend(85), late = spend(20, '2026-12-25T11:01:00.000Z'), rehearsal = spend(500, undefined, 'shadow');   // not-policy: fixture
    ctx.recorder.event('edges', { exact, lower, next, left, late, rehearsal });
    deepStrictEqual([exact, lower, next, left, late, rehearsal], [[near], [[near], [over]], [], [near], [], []]);
    return { ok: true };
  },
}];
