import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BrainDoor, type DoorIo } from '../../../kit/brain-door/live.js';
import { runBrainSupplyNode } from '../../../kit/brain-door/supply-node.js';
import { missionBrainFor } from '../../../kit/fleet-conductor/mission-brain.js';
import { recordBrainObservation } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-51390-PROOF',
  title: 'A remote named account with a recent success remains available after the host probe',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'repair-51390');
    mkdirSync(root, { recursive: true });
    const ledgerPath = join(root, 'ledger.jsonl');
    let now = Date.parse('2026-12-23T19:41:00Z');
    const io: DoorIo = { ledgerPath, now: () => now, gradeSteps: () => [],
      append: f => recordBrainObservation(f, ledgerPath),
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) };
    recordBrainObservation({ event: 'brain-observed', at: new Date(now - 60_000).toISOString(), by: 'fixture', host: 'msb1', provider: 'codex', account: 'team', fact: 'ok' }, ledgerPath);
    const door = new BrainDoor(io);
    const probe = await runBrainSupplyNode('probe-hosts', {}, { door, host: 'hq', hosts: () => ['msb1', 'aws11'], probeLocal: async () => [],
      probeRemote: h => ({ rows: [{ provider: 'codex', signedIn: h === 'msb1', ping: 'skipped', detail: null }] }) });
    if (probe.outcome !== 'ok') return simWorldFailure('remote probe failed', JSON.stringify(probe));
    const bodies = { backends: [], hqHost: 'hq', probe: () => null, relay: () => ({ why: 'no relay' }) };
    const ask = (host: string) => missionBrainFor(door, bodies, { host, native: true, relay: false, agent: 'codex' });
    const msb1 = ask('msb1');
    if ('wait' in msb1 || msb1.route !== 'terra-team' || !msb1.why.includes('terra-third: codex account sign-in')) return simWorldFailure('named remote account not selected alone', JSON.stringify(msb1));
    const aws11 = ask('aws11');
    if (!('wait' in aws11) || !aws11.wait.includes('terra-team') || !aws11.wait.includes('terra-third')) return simWorldFailure('signed-out host was offered codex', JSON.stringify(aws11));
    now += 121 * 60_000;
    const stale = ask('msb1');
    if (!('wait' in stale)) return simWorldFailure('stale success was offered', JSON.stringify(stale));
    ctx.recorder.event('repair-51390', { selected: msb1.route, absent: 'terra-third', signedOut: 'aws11', stale: true });
    return { ok: true };
  },
}];
