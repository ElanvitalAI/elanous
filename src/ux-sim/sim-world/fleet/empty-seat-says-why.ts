// A real run-table read against a synthetic refill snapshot.
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { readRunTable } from '../../../kit/run-table/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EMPTY-SEAT-SAYS-WHY', title: 'Free seats identify their server and unread reason',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const at = '2026-12-24T11:00:00.000Z';
    writeFileSync(join(dir, 'refill.json'), JSON.stringify({ at, room: { alpha: 2, beta: 0, gamma: 1 } }));
    const table = readRunTable(ctx.universeRoot, new Date(at));
    assert.deepEqual(table.emptySeats, [
      { host: 'alpha', seats: 2, why: 'reason not read' },
      { host: 'gamma', seats: 1, why: 'reason not read' },
    ]);
    // Exercise admission and the brain door, rather than writing the reasons the table reads.
    writeFileSync(join(dir, 'refill.json'), JSON.stringify({ at, room: { 'brain-host': 2, 'full-host': 0, 'disk-host': 0 } }));
    const atTime = new Date(at), p = loadFleetConductorPolicy();
    const goals: GoalRow[] = Array.from({ length: 10 }, (_, i) => ({ id: `G-${i}`, title: `G-${i}`, version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Edit.' }));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
    let unavailable = true, launched = 0;
    const ports = {
      hosts: () => ['brain-host', 'full-host', 'disk-host', 'clean-host'],
      resourceRoom: (h: string) => h === 'full-host' ? { cap: 0, left: 0, slots: 0, why: 'no batch slot' } : h === 'disk-host' ? { cap: 0, left: 0, slots: 0, why: 'below disk floor' } : { cap: 4, left: 4, slots: 4 },
      borrow: (h: string) => h === 'clean-host' ? 'cleanup not finished' : null,
      missionAvailable: () => ({ door: 'native', why: 'sim' }),
      missionBrain: () => unavailable ? { wait: 'no mission brain: unavailable' } : { door: 'native', agent: 'codex', route: 'codex', payer: 'codex', model: null, account: null, pace: null, why: 'sim' },
      launchMission: () => { launched++; return { ok: true, id: 'sim' }; }, mail: () => true,
    } as unknown as ConductorPorts;
    const d = { now: atTime, dir, runId: 'sim', ports, policy: { ...p, yield: { ...p.yield, explorationShare: 0, forcedCapsule: false } } };
    nodePlace(d);
    const before = readRunTable(ctx.universeRoot, atTime);
    assert.deepEqual(before.emptySeats.filter(s => ['brain-host', 'full-host', 'disk-host', 'clean-host'].includes(s.host)).sort((a, b) => a.host.localeCompare(b.host)), [
      { host: 'brain-host', seats: 2, why: 'no mission brain: unavailable' },
      { host: 'clean-host', seats: 0, why: 'cleanup not finished' },
      { host: 'disk-host', seats: 0, why: 'below disk floor' },
      { host: 'full-host', seats: 0, why: 'no batch slot' },
    ]);
    unavailable = false;
    nodePlace(d);
    assert(launched > 0, 'work starts when the brain returns');
    const after = readRunTable(ctx.universeRoot, atTime);
    assert.equal(after.emptySeats.some(s => s.host === 'brain-host' && s.why === 'no mission brain: unavailable'), false);
    writeFileSync(join(dir, 'empty-seat-reasons.json'), '{broken');
    assert.deepEqual(readRunTable(ctx.universeRoot, atTime).emptySeats, [{ host: 'brain-host', seats: 2, why: 'reason not read' }]);
    return { ok: true };
  },
}];
