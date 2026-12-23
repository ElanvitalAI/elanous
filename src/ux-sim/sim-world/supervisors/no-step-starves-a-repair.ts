// NO-STEP-STARVES-A-REPAIR. S: failures seen on main become repair goals in one step of the train manager and in the failure sweep. Q: 12-23, no
// repair goal came for hours: one slow step was resumed on every tick, and a row whose turn came while the conductor held its ledger went to the
// end of the line. A: the step that waited longest goes first, and a held ledger only delays the goal in its queue.
// Observation: lead-progress.json `waited`, the goal queue. Decision: longest wait first. Recovery: the queue is taken by the next round.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { leadTick } from '../../../land-graph/train/lead-tick.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { failures, recordFailure, sweepFailures, sweepPolicy } from '../../../kit/failure-inbox/index.js';
import { waitingGoals } from '../../../kit/fleet-conductor/goal-queue.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-STEP-STARVES-A-REPAIR', title: 'A step that never finishes leaves the next tick to the step that waited',
  async run(ctx) {
    let now = Date.parse('2026-12-23T10:00:00Z');
    const ticks: string[] = [];
    for (let i = 0; i < 6; i++) {
      const ran: string[] = [], tick = leadTick(ctx.universeRoot, () => now);
      const step = (name: string, sec: number, ends: boolean) => tick.stage(name, () => { ran.push(name); now += sec * 1000; return ends ? name : undefined; });
      await step('gap', 1, true); await step('main', 1, true); await step('slow', 3_600, false);
      tick.finish(); ticks.push(ran.join('+')); now += 60_000;
    }
    ctx.recorder.event('lead.ticks', { ticks });
    // the old order: the slow step alone on every tick after the first
    return ticks.slice(1).filter(t => t.includes('main')).length >= 2 && ticks.filter(t => t.includes('slow')).length >= 2 ? { ok: true } : simWorldFailure('the check of main starves', JSON.stringify(ticks));
  },
}, {
  id: 'NO-STEP-STARVES-A-REPAIR-LEDGER-HELD', title: 'A failure whose turn comes while the ledger is held still gets its goal',
  async run(ctx) {
    const root = ctx.universeRoot, t0 = Date.parse('2026-12-23T10:00:00Z');
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root); mkdirSync(dir, { recursive: true });
    const add = (pr: number, at: number) => recordFailure(`Main has new type errors from #${pr}`, { kind: 'loop', ref: `main-types:${pr}`, by: 'TRAIN-MANAGER', evidence: `src/part-${pr}.ts: error TS2322: wrong kind` }, root, at);
    const helpers = { register: () => {} };
    add(1, t0); await sweepFailures(root, t0 + 1_000, helpers);
    const before = Object.values(readLedger({ dir }).goals).length, id = add(2, t0 + 2_000);
    writeJsonAtomic(join(dir, 'conductor.lock'), { run: 'a-long-round', at: new Date().toISOString() });
    await sweepFailures(root, t0 + 3_000, helpers);
    const row = failures(root).find(r => r.id === id)!, seen = { before, queued: waitingGoals(dir).has(row.goalId ?? ''), error: row.error ?? null, status: row.status };
    ctx.recorder.event('inbox.held', seen);
    return seen.before === 1 && seen.queued && seen.error === null && seen.status === 'routed' ? { ok: true } : simWorldFailure('the failure has no goal', JSON.stringify(seen));
  },
}, {
  id: 'NO-STEP-STARVES-A-REPAIR-NEWEST-FIRST', title: 'A new failure gets its goal in the next sweep while a long line of older ones waits, and the oldest is not left behind',
  async run(ctx) {
    const root = ctx.universeRoot, t0 = Date.parse('2026-12-23T10:00:00Z'), max = sweepPolicy(root).maxRows;
    // written as the file holds them: the intake door takes only so many an hour
    const add = (line: string, ref: string, at: number) => { const id = `ROW-${ref.toUpperCase().replace(':', '-')}`;
      appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id, kind: 'loop', ref, by: 'TRAIN-MANAGER', line, evidence: line, count: 1, submitted: at, status: 'new' }) + '\n'); return id; };
    mkdirSync(root, { recursive: true });
    const word = (n: number) => String.fromCharCode(97 + Math.floor(n / 26) % 26, 97 + n % 26);
    const old = Array.from({ length: max + 20 }, (_, i) => add(`The part ${word(i)} stopped answering`, `part-${word(i)}`, t0 + i * 1_000));
    const flood = Array.from({ length: max }, (_, i) => add('Body hand-tab: stalled for a while', `pane-${word(i)}`, t0 + 600_000 + i)), fresh = add('Main has new type errors from #9', 'main-types:9', t0 + 500_000);
    await sweepFailures(root, t0 + 700_000, { register: () => {}, clock: () => 0 });
    const got = (id: string) => !!failures(root).find(r => r.id === id)?.routed, seen = { fresh: got(fresh), oldest: got(old[0]!), flood: flood.filter(got).length <= max / 2, all: failures(root).filter(r => r.routed).length <= max };
    ctx.recorder.event('inbox.order', { ...seen, max });
    return Object.values(seen).every(Boolean) ? { ok: true } : simWorldFailure('the new failure waits behind the old ones', JSON.stringify(seen));
  },
}];
