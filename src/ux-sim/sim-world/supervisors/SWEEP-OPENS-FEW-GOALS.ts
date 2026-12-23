// SWEEP-OPENS-FEW-GOALS — the sweep of the failure inbox comes back after a pause and finds hundreds of old records. It opens a few repair
// goals for them, those reported most often first, never for a PR that is already closed, and every new failure still gets its goal at once.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures, sweepFailures, type Helpers } from '../../../kit/failure-inbox/index.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'SWEEP-OPENS-FEW-GOALS', MIN = 60_000, HOUR = 60 * MIN, START = Date.parse('2026-12-24T00:00:00Z');
const at = (t: number) => new Date(t).toISOString();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A sweep opens only a few repair goals for old failures, the most repeated first, and none for a PR that is closed',
  async run(ctx) {
    const world = (name: string, rows: object[]) => {
      const root = join(ctx.universeRoot, name), dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
      writeFileSync(join(root, 'failure-inbox.jsonl'), rows.map(r => JSON.stringify(r) + '\n').join(''));
      const sweep = (t: number, more: Helpers = {}) => sweepFailures(root, t, { clock: () => 0, brain: async () => 'P1 long STRUCTURAL', register: () => {}, ...more });
      return { root, sweep, goals: () => Object.values(readLedger({ dir }).goals), row: (id: string) => failures(root).find(r => r.id === id)! };
    };
    const red = (id: string, submitted: number, count = 1) => ({ id, kind: 'test', by: 'pregate:x', ref: `src/${id}.test.ts > works`, line: `src/${id}.test.ts > works`, submitted, count, status: 'new' });
    const max = opsNumber('failure-inbox.yaml#sweep_goals_max', ctx.universeRoot), perHour = opsNumber('failure-inbox.yaml#sweep_goals_per_hour', ctx.universeRoot);

    // C1 60 old records and 4 new ones: the new ones all get a goal, the old ones `max`, those with the highest counts.
    const old = Array.from({ length: 60 }, (_, i) => red('OLD' + i, START - 30 * HOUR + i * MIN, i % 20)), fresh = Array.from({ length: 4 }, (_, i) => red('NEW' + i, START - 5 * MIN));
    const w = world('backlog', [...old, ...fresh]); await w.sweep(START);
    const of = (p: string) => w.goals().filter(g => g.id.includes(p)).map(g => g.id.replace(/^(FU-MAIN|FAIL-STRUCT)-/u, '')).sort();
    ctx.recorder.event('first-sweep', { old: of('OLD'), fresh: of('NEW') });
    assert.equal(of('NEW').length, 4); assert.equal(of('OLD').length, max);
    assert.deepEqual(of('OLD'), ['OLD19', 'OLD39', 'OLD59'].slice(0, max));
    // C2 sweeps every 3 minutes until one more would pass the hour's limit, then the last one of the hour: never more than the hour allows, and the
    // next hour goes on with others. The sweeps in between would only repeat that refusal (40 of them took 52 s).
    const full = Math.ceil(perHour / max) * 3, hour = (from: number) => [...Array.from({ length: full / 3 }, (_, i) => from + i * 3), from + full, from + 57];
    for (const m of hour(0).slice(1)) await w.sweep(START + m * MIN);
    assert.equal(of('OLD').length, perHour);
    for (const m of hour(60)) await w.sweep(START + m * MIN);
    assert.equal(of('OLD').length, perHour * 2);
    assert.equal(w.row('OLD0').status, 'new', 'a record that waits stays open'); assert.equal(w.row('OLD0').escalated, undefined, 'waiting for a place calls nobody');

    // E1 a PR record: merged or closed ends the record without a goal; closed and reported again after that keeps it; open gets its repair.
    const pr = (n: number, lastSeen = START - 20 * HOUR) => ({ id: 'PR' + n, kind: 'pr', ref: '#' + n, by: 'TRAIN', line: 'conflict with main ' + n, head: 'a'.repeat(40), submitted: START - 21 * HOUR, lastSeen, count: 2, status: 'new' });
    const state = { 1: 'MERGED', 2: 'CLOSED', 3: 'CLOSED', 4: 'OPEN' } as Record<number, string>;
    const p = world('prs', [pr(1), pr(2), pr(3, START - 2 * HOUR), pr(4)]), prState = (n: number) => ({ state: state[n]!, closedAt: state[n] === 'OPEN' ? null : at(START - 10 * HOUR) });
    for (const m of [0, 3]) await p.sweep(START + m * MIN, { prState });
    ctx.recorder.event('prs', { rows: failures(p.root).map(r => [r.id, r.status, r.proof ?? null]) });
    assert.deepEqual([1, 2, 3].map(n => [p.row('PR' + n).proof, p.row('PR' + n).closed !== undefined]), [['PR merged #1', true], ['pr-closed #2', true], [undefined, false]]);
    assert.deepEqual(p.goals().map(g => g.id), ['LAND-REPAIR-4']);
    // E2 the PR cannot be read: a new failure gets its goal all the same. For an old one no goal and no close now, the error is on the record, and the next sweep asks again.
    const unread = () => { throw Error('PR state unavailable #4'); }, f = world('unread-new', [{ ...pr(4), submitted: START - 5 * MIN }]);
    await f.sweep(START, { prState: unread }); assert.deepEqual(f.goals().map(g => g.id), ['LAND-REPAIR-4']);
    const u = world('unread', [pr(4)]); await u.sweep(START, { prState: unread });
    assert.deepEqual([u.goals(), u.row('PR4').closed, /unavailable/u.test(u.row('PR4').error ?? '')], [[], undefined, true]);
    await u.sweep(START + 3 * MIN, { prState }); assert.deepEqual(u.goals().map(g => g.id), ['LAND-REPAIR-4']);
    // E3 the time ends while a new failure is looked at: it is first in the next sweep, before 60 old ones, and has its goal.
    const late = world('late', [...old, red('LATE', START - 5 * MIN)]); let slow = true, t = 0;
    const tick = (m: number) => { t = 0; return late.sweep(START + m * MIN, { clock: () => t, brain: async id => { if (slow && id.includes('LATE')) t = 10 * MIN; return 'P1 long STRUCTURAL'; } }); };
    const lateGoal = () => late.goals().some(g => g.id.includes('LATE'));
    await tick(0); assert.deepEqual([late.row('LATE').status, lateGoal()], ['new', false]);
    slow = false; await tick(3); assert.equal(lateGoal(), true);
    ctx.recorder.event('late', { goal: lateGoal() });
    return { ok: true };
  },
}];
