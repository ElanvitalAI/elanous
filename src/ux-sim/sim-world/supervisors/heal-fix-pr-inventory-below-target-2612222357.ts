// Replay the WATCH inventory finding and a real fleet placement with one failed host.
import { mkdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { writeJsonAtomic, readJson } from '../../../kit/homeostasis/ledger.js';
import { heldHosts, loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { openTriggerRegistry, registerTrigger, requestFire } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-PR-INVENTORY-BELOW-TARGET-2612222357', title: 'Inventory warning does not stop placement',
  async run(ctx) {
    const root = ctx.universeRoot, now = Date.parse('2026-12-22T23:57:00Z'), head = 'a'.repeat(40);
    const date = new Date(now), dir = join(root, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    for (const path of ['elan/organs/op/landing-audit.jsonl', 'elan/organs/op/ceo-ticks.jsonl', 'elan/organs/pipeline-council/ticks.jsonl', 'elan/organs/capacity-council/ticks.jsonl', 'stage-meter/last-tick.json', 'loop-agents/steward-mail/last-tick.json', 'loop-agents/heal/last-tick.json']) {
      writeJsonAtomic(join(root, path), { at: date.toISOString() }); utimesSync(join(root, path), date, date);
    }
    writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: date.toISOString(), head, status: 'green' });
    const db = openTriggerRegistry(root);
    try {
      for (const graph of ['pr-triage', 'land-graph']) registerTrigger(db, readTriggerDecl(`graphs/triggers/${graph}.yaml`, process.cwd()), { now: new Date(now - 60000) });
    } finally { db.close(); }
    const prs = Array.from({ length: 1000 }, (_, i) => ({ number: i + 1, headRefOid: head, updatedAt: new Date(now - (i < 668 ? 3 : 1) * 3600000).toISOString() }));
    const watch = catchTick(root, now, { decisions: [], hosts: () => ['minih', 'aws2'], snapshot: { at: now, count: 1000, prs },
      git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }),
      door: () => ({ rc: 0, out: '' }),
      surgery: { wake: (graph, reason, at) => { const registry = openTriggerRegistry(root); try { return requestFire(registry, graph, at, reason) ? true : 'not requested'; } finally { registry.close(); } },
        value: () => 'not asked', repair: cell => cell.id } });
    const registry = openTriggerRegistry(root);
    let fires: number;
    try { fires = (registry.query('SELECT COUNT(*) AS n FROM graph_trigger_fires WHERE graph_id = ?').get('land-graph') as { n: number }).n; } finally { registry.close(); }
    const goal: GoalRow = { id: 'A', version: '0.4.6', kind: 'implement', world: 'ops', priority: 'P0', title: 'A', done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: '2026-12-22T00:00:00Z', triedHosts: [], goal: 'goal A' };
    writeJsonAtomic(join(dir, 'ledger.json'), { goals: { A: goal }, batches: {}, pregates: {} });
    const launched: string[] = [];
    const ports = { hosts: () => ['minih', 'aws2'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
      accountPin: () => ({ account: null, why: 'test' }), launch: (host: string) => { launched.push(host); return host === 'minih' ? { ok: false, detail: 'mkdir: No space left on device' } : { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
    const deps: ConductorDeps = { now: date, dir, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
    const place = nodePlace(deps), ledger = readLedger(deps);
    const held = [...heldHosts(deps, ledger)], later = [...heldHosts({ now: new Date(now + 20 * 60000) }, ledger)];
    const heal = readJson<{ episodes: Record<string, { line: string; status: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
    const result = { warning: watch.result.active.includes('PR inventory below target:open-prs'), fires, outcome: place.outcome, launched, held, later,
      episode: Object.values(heal?.episodes ?? {}).some(e => e.line === 'PR inventory below target' && e.status === 'open') };
    ctx.recorder.event('inventory-replay', result);
    const failures: string[] = [];
    const lineExpected = { outcome: 'placed', launched: ['minih', 'aws2'] };
    const lineObserved = { outcome: place.outcome, launched };
    const freeExpected = { held: ['minih'], later: [] };
    const freeObserved = { held, later };
    if (place.outcome !== 'placed' || launched.join(',') !== 'minih,aws2')
      failures.push(`C1 the rest of the line goes on: expected ${JSON.stringify(lineExpected)}, observed ${JSON.stringify(lineObserved)}`);
    if (held.join(',') !== 'minih' || later.length !== 0)
      failures.push(`C1 nobody has to free it: expected ${JSON.stringify(freeExpected)}, observed ${JSON.stringify(freeObserved)}`);
    if (place.outcome !== 'placed' || launched.join(',') !== 'minih,aws2' || held.join(',') !== 'minih' || later.length !== 0)
      failures.push(`U1 the readings of «PR inventory below target»: expected ${JSON.stringify({ ...lineExpected, ...freeExpected })}, observed ${JSON.stringify({ ...lineObserved, ...freeObserved })}`);
    if (!result.warning || !result.episode || fires !== 1 || place.outcome !== 'placed' || launched.join(',') !== 'minih,aws2' || held.join(',') !== 'minih' || later.length !== 0)
      failures.push(`U1 the readings of «PR inventory below target»: expected ${JSON.stringify({ warning: true, episode: true, fires: 1, ...lineExpected, ...freeExpected })}, observed ${JSON.stringify(result)}`);
    if (failures.length) return simWorldFailure(failures.join('\n'));
    return { ok: true };
  },
}];
