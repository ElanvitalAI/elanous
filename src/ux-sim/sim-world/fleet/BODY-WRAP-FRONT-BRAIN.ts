// BODY-WRAP-FRONT-BRAIN: inject an environment refusal at the conductor's real placement entry.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { runBodyWrap, type WrapRow } from '../../../worker/body-wrap.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-WRAP-FRONT-BRAIN', title: 'A brain mismatch redirects work without counting a failure',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'conductor'); mkdirSync(dir, { recursive: true });
    const ledger = join(dir, 'ledger.json');
    writeFileSync(ledger, JSON.stringify({ goals: { G: { id: 'G', version: 'v', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: '', status: 'verified', attempts: 0, at: '2026-12-21T07:00:00Z', triedHosts: [], goal: 'test', files: [] } }, batches: {}, pregates: {} }));
    const calls: string[] = [];
    const ports = { hosts: (_: string, r?: { candidates: { host: string }[] }) => r ? r.candidates.map(c => c.host) : ['sim-a', 'sim-b'],
      batchHost: (hostname: string) => ({ hostname, cpus: 18, load1: 5, totalRamMb: 131072, freeRamMb: 120000 }), preemptible: () => true,
      throughput: () => ({ lands: null, target: null }), boards: () => [], accountPin: () => ({ account: null, why: 'sim' }),
      launch: (host: string) => { calls.push(host); return host === 'sim-a' ? { ok: false, notStarted: true, detail: 'environment: the model and the provider name two different brains' } : { ok: true, detail: 'ok' }; },
      openPrs: () => [], mainSubjectsRead: () => [], crossStatus: () => new Map() } as unknown as ConductorPorts;
    const tick = (id: string) => nodePlace({ dir, ports, policy: loadFleetConductorPolicy(), now: new Date('2026-12-21T10:47:00Z'), runId: id } as ConductorDeps);
    tick('first'); tick('second');
    const result = JSON.parse(readFileSync(ledger, 'utf8')) as { goals: Record<string, { status: string; attempts: number; host?: string }>; batches: Record<string, { outcomes?: { class: string }[] }> };
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { kind: string });
    ctx.recorder.event('brain-mismatch', { calls, goal: result.goals.G, events: events.map(e => e.kind), batches: result.batches } as never);
    if (calls.join(',') !== 'sim-a,sim-b' || result.goals.G?.status !== 'placed' || result.goals.G.host !== 'sim-b' || result.goals.G.attempts !== 0 || !events.some(e => e.kind === 'environment-error') || !Object.values(result.batches).some(b => b.outcomes?.some(o => o.class === 'environment'))) {
      return simWorldFailure('brain mismatch did not redirect without spending a goal attempt', JSON.stringify({ calls, goal: result.goals.G, events, batches: result.batches }));
    }
    const folderRows: WrapRow[] = []; let folderBroken = true; const folderActs: string[] = [];
    const folder = await runBodyWrap({ acts: ['prepare'], record: row => folderRows.push(row), undo: async () => true, now: () => 1, turns: () => 0,
      step: async name => name === 'prepare' && folderBroken ? 'error: could not lock config file .git/config: File exists' : null,
      repair: async refusal => { folderActs.push(refusal.act); folderBroken = false; return null; } });
    const seatRows: WrapRow[] = []; const seatActs: string[] = [];
    const seat = await runBodyWrap({ acts: ['seat'], record: row => seatRows.push(row), undo: async () => true, now: () => 1, turns: () => 0,
      step: async name => name === 'place' ? 'no room on this seat' : null,
      repair: async refusal => { seatActs.push(refusal.act); return null; } });
    ctx.recorder.event('wrap-front', { folder: { ok: folder.ok, repairs: folder.repairs, acts: folderActs, rows: folderRows }, seat: { ok: seat.ok, limit: seat.limit, why: seat.why, repairs: seat.repairs, acts: seatActs, path: seat.run.path, rows: seatRows } } as never);
    if (!folder.ok || folder.repairs !== 1 || folderActs.join(',') !== 'prepare' || folderRows.filter(r => r.step === 'work' && r.outcome === 'ok').length !== 1)
      return simWorldFailure('folder repair did not allow work to continue', JSON.stringify({ folder, folderRows, folderActs }));
    if (seat.ok || seat.repairs !== 2 || seatActs.join(',') !== 'seat,seat' || seat.limit !== 'same' || seat.run.path.at(-1) !== 'up' || !seat.why.includes('limit reached: «seat» 2 times for no-seat'))
      return simWorldFailure('two unavailable seats did not escalate with the blocking limit', JSON.stringify({ seat, seatRows, seatActs }));
    return { ok: true as const };
  },
}];
