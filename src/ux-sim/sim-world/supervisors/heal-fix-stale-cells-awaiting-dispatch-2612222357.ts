import { deepStrictEqual, equal, match } from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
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
    return { ok: true };
  },
}];
