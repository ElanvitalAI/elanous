import { deepStrictEqual, equal, match } from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { goal as contractedGoal, world } from '../fleet/fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-STALE-CELLS-AWAITING-DISPATCH-2612222357',
  title: 'A failed host rests while stale cells continue dispatching',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-22T23:57:34.086Z'), at = now.toISOString();
    const db = openTriggerRegistry(root);
    try {
      for (const id of ['fleet-conductor', 'pr-triage']) registerTrigger(db, readTriggerDecl(`graphs/triggers/${id}.yaml`, process.cwd()), { now });
    } finally { db.close(); }
    const goal = (id: string, over: Partial<GoalRow> = {}): GoalRow => ({ id, version: '0.4.25', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: '2026-12-22T20:00:00.000Z', triedHosts: [], goal: `Implement ${id}`, ...over });
    writeJsonAtomic(join(dir, 'ledger.json'), { goals: {
      failed: goal('failed', { status: 'autopsy', host: 'bad', attempts: 1, summary: 'fatal: No space left on device' }),
      unrelated: goal('unrelated'),
    }, batches: {}, pregates: {} });
    writeJsonAtomic(join(dir, 'candidates.json'), { at, capacity: { freeHosts: 2 }, supply: { read: true } });
    const watch = catchTick(root, +now, { git: () => ({ status: 1, stdout: '', stderr: '' }), hosts: () => ['bad', 'good'], decisions: [],
      snapshot: { at: +now, count: 1000 }, door: () => ({ rc: 0, out: '' }) }).result;
    equal(watch.numbers.stale_owned_cells, 1);
    const registry = openTriggerRegistry(root);
    try { equal((registry.query("SELECT count(*) AS n FROM graph_trigger_fires WHERE graph_id = 'fleet-conductor'").get() as { n: number }).n, 1); } finally { registry.close(); }
    const launched: string[] = [];
    const ports = { hosts: () => ['bad', 'good'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
      accountPin: () => ({ account: null, why: 'fixture' }), launch: (host: string) => { launched.push(host); return { ok: true, detail: 'started' }; } } as unknown as ConductorPorts;
    const d = { dir, ports, now, runId: 'scene', policy: loadFleetConductorPolicy() };
    nodeAutopsy(d);
    let ledger = readLedger(d);
    equal(ledger.hostHolds?.bad?.until, '2026-12-23T00:17:34.086Z');
    equal(ledger.hostHolds?.bad?.why, 'infra: no space left on device');
    equal(ledger.goals.failed?.attempts, 1);
    equal(nodePlace(d).outcome, 'placed');
    deepStrictEqual(launched, ['good']);
    ledger = readLedger(d);
    equal(Object.values(ledger.batches)[0]?.host, 'good');
    // Release the completed fixture batch, then let the clock reach the exact expiry.
    for (const batch of Object.values(ledger.batches)) batch.state = 'harvested';
    ledger.goals.next = goal('next');
    writeJsonAtomic(join(dir, 'ledger.json'), ledger);
    const later = { ...d, now: new Date('2026-12-23T00:17:34.086Z'), ports: { ...ports, hosts: () => ['bad'] } };
    equal(nodePlace(later).outcome, 'placed');
    deepStrictEqual(launched, ['good', 'bad']);
    ledger = readLedger(later);
    equal(ledger.hostHolds?.bad, undefined);
    equal(ledger.hostHoldCounts?.['infra: no space left on device'], 1);
    match(readFileSync(join(dir, 'events.jsonl'), 'utf8'), /host-held/);
    ctx.recorder.event('stale-dispatch', { stale: 1, launched, diagnostic: 'infra: no space left on device' });

    // Replay independently: WATCH's registered request must drive the production graph runner,
    // not the direct node calls above. The other goal has a board contract, as a real goal must.
    const replayRoot = join(root, 'trigger-replay');
    const replay = world(replayRoot, 'fleet', { goals: [], batches: [], hosts: ['bad', 'good'] });
    const state = join(replayRoot, 'fleet');
    const replayNow = new Date(at);
    writeJsonAtomic(join(replay.dir, 'ledger.json'), { goals: {
      failed: goal('failed', { status: 'autopsy', host: 'bad', attempts: 1, summary: 'fatal: No space left on device' }),
      unrelated: { ...goal('unrelated'), goal: contractedGoal('unrelated', 'verified').goal },
    }, batches: {}, pregates: {} });
    writeJsonAtomic(join(replay.dir, 'candidates.json'), { at, capacity: { freeHosts: 2 }, supply: { read: true } });
    const replayDb = openTriggerRegistry(state);
    try {
      for (const id of ['fleet-conductor', 'pr-triage']) registerTrigger(replayDb, readTriggerDecl(`graphs/triggers/${id}.yaml`, process.cwd()), { now: replayNow });
      const reading = catchTick(state, +replayNow, { git: () => ({ status: 1, stdout: '', stderr: '' }), hosts: () => ['bad', 'good'], decisions: [],
        snapshot: { at: +replayNow, count: 1000 }, door: () => ({ rc: 0, out: '' }) }).result;
      const recorded = JSON.parse(readFileSync(join(state, 'loop-agents/fed-auditor/catch/numbers.json'), 'utf8')) as { numbers: { stale_owned_cells: number }; waited_long: string[] };
      equal(reading.numbers.stale_owned_cells, 1, 'WATCH observed stale goals');
      equal(recorded.numbers.stale_owned_cells, reading.numbers.stale_owned_cells, 'recorded stale reading comes from WATCH');
      deepStrictEqual(recorded.waited_long, ['unrelated']);
      const fire = replayDb.query("SELECT status, reason FROM graph_trigger_fires WHERE graph_id = 'fleet-conductor'").get() as { status: string; reason: string };
      deepStrictEqual(fire, { status: 'retry-wait', reason: 'DISPATCH stale cells' });

      const paths: string[][] = [];
      const probes = { now: () => replayNow, watch: async () => null, mtimeMs: () => null, readJson: () => undefined, readLines: () => [],
        cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
        publishedVersions: async () => [], installedVersion: async () => null };
      const tick = () => tickTriggers(replayDb, { now: () => replayNow, probes, vars: { stateRoot: state, seatState: state },
        runGraph: async (decl, input, runId) => {
          const result = await runGraph(decl.file, { input, runId, quiet: true, deps: { root: state, startedBy: 'trigger',
            // Only the process boundary is replaced: execute the actual recipe's conductor command
            // with fake fleet ports and a deterministic clock, leaving graph routing to the runner.
            runBash: async (body) => {
              const command = /graph-nodes\.ts["']? ([a-z-]+)/.exec(body)?.[1];
              if (!command) throw new Error(`unexpected conductor recipe: ${body}`);
              const out = await runConductorNode(command, { ...replay.d(runId), now: replayNow });
              return { stdout: JSON.stringify(out) + '\n', stderr: '', exitCode: 0 };
            } } });
          paths.push(result.path);
          return { status: result.status, runId, ...(result.status === 'done' ? {} : { error: result.reason }) };
        }, postCard: async () => '', scheduleAction: async () => {} }, { only: 'fleet-conductor' });
      const firstTick = await tick();
      equal(firstTick.some(e => e.event === 'fired'), true, 'WATCH request dispatched');
      equal(paths[0]?.includes('autopsy'), true, 'triggered graph reached repair');
      equal(paths[0]?.includes('place'), true, 'triggered graph reached placement');
      deepStrictEqual(replay.seen.launched, ['good:unrelated'], `expected [good:unrelated], observed ${JSON.stringify(replay.seen.launched)}`);
      let replayLedger = readLedger({ dir: replay.dir });
      equal(replayLedger.goals.unrelated?.status, 'placed', 'unrelated goal progressed');
      equal(replayLedger.hostHolds?.bad?.until, '2026-12-23T00:17:34.086Z', 'bad host has bounded hold');
      equal(replayLedger.hostHolds?.bad?.why, 'infra: no space left on device');
      equal(replayLedger.goals.failed?.attempts, 1);
      match(readFileSync(join(replay.dir, 'events.jsonl'), 'utf8'), /host-held/);

      // A later trigger comes at the expiry; nothing edits or frees the hold.
      replayLedger.goals.next = contractedGoal('next', 'verified');
      writeJsonAtomic(join(replay.dir, 'ledger.json'), replayLedger);
      replayNow.setTime(+replayNow + 20 * 60_000);
      replay.d('expiry').ports.hosts = () => ['bad'];
      equal(!!requestFire(replayDb, 'fleet-conductor', replayNow, 'expiry tick'), true);
      const secondTick = await tick();
      equal(secondTick.some(e => e.event === 'fired'), true, 'expiry tick dispatched');
      deepStrictEqual(replay.seen.launched, ['good:unrelated', 'bad:next'], 'expected automatic return of bad host');
      replayLedger = readLedger({ dir: replay.dir });
      equal(replayLedger.hostHolds?.bad, undefined, 'expired host hold cleared by product');
      equal(replayLedger.hostHoldCounts?.['infra: no space left on device'], 1);
      ctx.recorder.event('stale-dispatch-replay', { stale: recorded.numbers.stale_owned_cells, waited: recorded.waited_long,
        launched: replay.seen.launched, diagnostic: replayLedger.goals.failed?.summary, paths });
    } finally { replayDb.close(); }
    return { ok: true };
  },
}];
