import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { failures, sweepFailures, sweepPolicy, type Failure, type Helpers } from '../../../kit/failure-inbox/index.js';
import { runFailureSweep } from '../../../kit/failure-inbox/sweep-worker.js';
import { writeJsonAtomic, readJson } from '../../../kit/homeostasis/ledger.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { createBody, liveDeps } from '../../../loop-agent/bodies/train-manager.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const now = new Date('2026-12-22T00:00:00Z');
const inbox = (root: string) => join(root, 'failure-inbox.jsonl');
const row = (i: number): Failure => ({ id: 'synthetic-' + i, kind: 'other', line: 'Synthetic failure', count: 1,
  submitted: +now, routed: +now, status: 'routed', owner: 'RECOVERY', verdict: 'STRUCTURAL', cell: 'fixture-' + i });
const seed = (root: string, rows: Failure[]) => { mkdirSync(root, { recursive: true }); writeFileSync(inbox(root), rows.map(r => JSON.stringify(r) + '\n').join('')); };
// RUN-DOCTOR owns the inbox sweep now (LAND-LEAD-TICK-BOUNDED); the train manager's tick must finish without doing it.
async function tick(root: string, helpers: Helpers | undefined, elapsed: () => number) {
  const card = loadCard('train-manager')!;
  const home = join(root, 'loop-agents', card.id);
  const gate = mainRatchetGate(root, () => 'a'.repeat(40), async () => [], undefined, undefined, undefined, () => now);
  await gate.measured(gate.tip(), { rc: 0, out: '' });
  const live = liveDeps(root, card, { verifier: { gate, ready: () => true, clock: () => now,
    check: async () => { throw Error('Fresh measurement must not run again'); } }, failureHelpers: helpers });
  const body = createBody({ stateRoot: root, card }, { ...live, registerDevTaskGap: undefined,
    refusals: undefined, readLedger: () => [], listPrs: async () => [], policy: () => null,
    overlap: undefined, trainStall: undefined, sense: undefined, post: () => { throw Error('Unexpected external mail'); } });
  const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {}, speak: () => {}, llm: null };
  const registry = parse(readFileSync(join(policiesDir(), 'trigger-registry.yaml'), 'utf8'));
  const timeout = (registry.run_timeout.per_graph?.['train-manager-agent'] ?? registry.run_timeout.default_sec) * 1000;
  return runLockedTick(home, async () => {
    const result = await tickAgent(card, body, ports, now);
    // Virtual door watchdog: deterministic work time, independent of host load (R-TST40).
    if (elapsed() >= timeout) throw Error('TRAIN-MANAGER run timeout');
    return result;
  }, () => now);
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-TRAIN-MANAGER-SWEEP-BUDGET-PROOF', title: 'Large inbox finishes the real train-manager tick', async run(ctx) {
    const root = ctx.universeRoot;
    // Source: board contract U1 (700 open rows); virtual row/stage cost models the observed slow event loop.
    seed(root, Array.from({ length: 700 }, (_, i) => row(i)));
    let ms = 0;
    try { await tick(root, { clock: () => { ms += 1000; return ms; } }, () => ms); }
    catch (error) {
      if (!String(error).includes('TRAIN-MANAGER run timeout')) throw error;
      assert(!existsSync(join(root, 'loop-agents/train-manager/last-tick.json')));
      return simWorldFailure('run timeout; last-tick absent', 'tick must finish within its run timeout');
    }
    const home = join(root, 'loop-agents', 'train-manager');
    assert(!existsSync(join(root, 'failure-inbox-sweep.json')), 'the train manager must leave the sweep to its owner');
    ms = 0;
    const sweep = await sweepFailures(root, +now, { clock: () => { ms += 1000; return ms; } });
    assert.equal(sweep.status, 'partial');
    assert(sweep.processed > 0);
    assert(existsSync(join(home, 'last-tick.json')));
    assert(ms < 700 * 1000, 'the sweep must stop at its budget');
    const first = Object.keys(readJson<any>(join(root, 'failure-inbox-sweep.json'))!.cursor);
    const second = await sweepFailures(root, +now);
    assert.equal(second.processed, sweepPolicy(root).maxRows);
    const cursor = Object.keys(readJson<any>(join(root, 'failure-inbox-sweep.json'))!.cursor);
    assert(cursor.length > first.length, 'cursor must resume beyond the previous slice');
    // Also exercise the production process boundary: the parent reaps before returning to finish.
    assert((await setOpsValue({ key: 'failure-inbox.yaml#sweep_budget_sec', value: 1, by: 'OP', why: 'Synthetic wall deadline' }, { stateRoot: root })).ok);
    assert.equal((await runFailureSweep(root, +now)).status, 'partial');
    ctx.recorder.event('sweep', { open_rows: failures(root).length, tick_finished: true, last_tick_written: true, sweep: sweep.status });
    return { ok: true };
  } },
  { id: 'GOAL-TRAIN-MANAGER-SWEEP-BUDGET-EDGE-CONCURRENT', title: 'Concurrent appends and closure survive; unchanged routed rows skip', async run(ctx) {
    const root = ctx.universeRoot, current = { ...row(0), door: 'retry-host', verdict: 'QUICK' };
    seed(root, [current]);
    let calls = 0;
    await sweepFailures(root, +now, { act: async () => {
      calls++;
      appendFileSync(inbox(root), JSON.stringify({ ...current, count: 2, evidence: 'Concurrent repeat', closed: +now, status: 'closed', proof: 'test green concurrent' }) + '\n');
      appendFileSync(inbox(root), JSON.stringify(row(1)) + '\n');
      return 'host ready synthetic';
    } });
    assert.equal(calls, 1);
    assert.equal(failures(root).length, 2);
    assert.equal(failures(root)[0]!.proof, 'test green concurrent');
    assert.equal(failures(root)[0]!.count, 2);
    assert.equal((await sweepFailures(root, +now)).processed, 1);
    assert.equal((await sweepFailures(root, +now)).processed, 0);
    // A new unrouted append takes priority over older touched rows, even with a one-row budget.
    assert((await setOpsValue({ key: 'failure-inbox.yaml#sweep_max_rows', value: 1, by: 'OP', why: 'Synthetic priority proof' }, { stateRoot: root })).ok);
    appendFileSync(inbox(root), JSON.stringify({ ...row(2), status: 'new', routed: undefined, kind: 'loop', ref: 'supply-refill' }) + '\n');
    await sweepFailures(root, +now);
    assert.equal(failures(root).find(r => r.id === 'synthetic-2')?.owner, 'SUPPLY');
    ctx.recorder.event('sweep', { rows_lost: 0, rows_doubled: 0 });
    return { ok: true };
  } },
  { id: 'GOAL-TRAIN-MANAGER-SWEEP-BUDGET-EDGE-EMPTY', title: 'Empty and closed inboxes finish without graph work', async run(ctx) {
    for (const closed of [false, true]) {
      const root = join(ctx.universeRoot, String(closed));
      seed(root, closed ? [{ ...row(0), closed: +now, status: 'closed' }] : []);
      await tick(root, {}, () => 0);
      assert.equal((await sweepFailures(root, +now)).status, 'skipped');
      assert(existsSync(join(root, 'loop-agents/train-manager/last-tick.json')));
    }
    ctx.recorder.event('sweep', { sweep: 'skipped', tick_finished: true });
    return { ok: true };
  } },
];
