import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-C1F02D16-11145-1-PROOF', title: 'Deadline cancellation retains diagnostic context',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'deadline-harvest'); mkdirSync(dir, { recursive: true });
    const at = '2026-12-07T00:00:00.000Z', reply = '2026-12-07T00:01:00.000Z';
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, missionDeadlineMin: 90 } };
    const goals: Ledger['goals'] = {}, batches: Ledger['batches'] = {};
    for (const id of ['success', 'deferred', 'shipping', 'unknown']) {
      goals[id] = { id, kind: 'implement', title: id, version: 'test', world: 'ops', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', batch: id, host: id, attempts: 0, at, triedHosts: [] };
      batches[id] = { id, at, host: id, executionPath: 'mission', state: 'placed', goals: [id], account: null };
    }
    const calls: string[] = [];
    const ports = { hosts: () => ['success', 'deferred', 'shipping', 'unknown'],
      readMission: (_host: string, id: string) => ({ status: 'running', ...(id === 'unknown' ? {} : { id: `mission-${id}`, lastReplyAt: reply }), ...(id === 'shipping' ? { shipping: true } : {}) }),
      cancelMission: (_host: string, id: string) => { calls.push(id); return id !== 'deferred'; },
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-07T01:30:00Z'), policy, runId: 'sim', ports };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    nodeHarvest(d);
    const ledger = readLedger(d);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const event = events.find(e => e.kind === 'mission-cancelled' && e.batch === 'success');
    const unknown = events.find(e => e.kind === 'mission-cancelled' && e.batch === 'unknown');
    const failure = JSON.stringify(ledger.goals.success);
    const required = ['mission-success', 'success', '2026-12-07T00:00:00.000Z', 'deadlineMin=90', '2026-12-07T00:01:00.000Z', 'cause=unknown'];
    if (!required.every(v => failure.includes(v))) return simWorldFailure(`harvest failure missing diagnostic context: ${failure}`);
    if (!event || event.missionId !== 'mission-success' || event.host !== 'success' || event.placedAt !== '2026-12-07T00:00:00.000Z' || event.deadlineMin !== 90 || event.lastReplyAt !== '2026-12-07T00:01:00.000Z') return simWorldFailure(`cancel event missing diagnostic context: ${JSON.stringify(event)}`);
    if (unknown?.missionId !== 'unavailable' || unknown?.lastReplyAt !== 'unavailable' || !JSON.stringify(ledger.goals.unknown).includes('lastReplyAt=unavailable')) return simWorldFailure(`unknown facts must be explicit: ${JSON.stringify(unknown)}`);
    if (ledger.batches.deferred?.state !== 'placed' || ledger.goals.deferred?.status !== 'placed') return simWorldFailure('unconfirmed cancellation did not remain placed');
    if (ledger.batches.shipping?.state !== 'placed' || ledger.batches.shipping?.shipping !== true || calls.includes('shipping')) return simWorldFailure('shipping mission was cancelled');
    if (calls.sort().join(',') !== 'deferred,success,unknown') return simWorldFailure(`unexpected cancel calls: ${calls}`);
    ctx.recorder.event('deadline-context.checked', { success: true, deferred: true, shipping: true, unavailable: true });
    return { ok: true };
  },
}];
