import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import { leasesPath, resRoot } from '../../../res-graphs/burst.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-WIN-REAL-HOST-DOWN-ANTIGEN',
  title: 'A silent physical Windows worker raises a safe handoff',
  async run(ctx) {
    const root = ctx.universeRoot;
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    mkdirSync(resRoot(root), { recursive: true });
    writeFileSync(leasesPath(resRoot(root)), '[]');
    const now = new Date('2026-12-23T00:00:00.000Z');
    const at = '2026-12-22T23:57:00.000Z';
    const down = `world-worker-${ctx.seed}`;
    const spare = `world-spare-${ctx.seed}`;
    const loaded = loadFleetConductorPolicy(undefined, root);
    const policy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0 } };
    const goal = { id: 'G1', status: 'placed', batch: 'old', host: down, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: 'G1', done: 'done', route: 'goal', why: 'sim', attempts: 1, at, goal: 'G1', triedHosts: [] };
    const old = { id: 'old', host: down, goals: ['G1'], state: 'placed', executionPath: 'mission', at, missionId: 'original' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { G1: goal }, batches: { old }, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
    const signals: string[] = [], launches: string[] = [];
    let hostLive = true;
    const ports = {
      hosts: () => hostLive ? [down, spare] : [spare], hostTags: (h: string) => h === down ? ['os:windows', 'billing:owned'] : ['os:linux'],
      preemptible: () => false, readMission: () => ({ unreachable: 'host down' }),
      missionAvailable: () => missionDoorFor({ nativeLogin: true, relayCli: false, relayEnabled: false, relayUrl: null }),
      accountPin: () => ({ account: null, why: 'sim' }), prView: () => null,
      launchMission: (h: string) => { launches.push(h); return { ok: true, id: 'replacement' }; },
      mail: (_key: string, _from: string, to: string) => { signals.push(to); return true; },
    } as unknown as ConductorPorts;
    const d = { now, dir, seatState: root, runId: 'sim', policy, ports };
    for (let tick = 0; tick < policy.placement.unreachableTicks; tick++) nodeHarvest(d);
    if (signals.length !== 0) return simWorldFailure('live physical Windows host raised an unreachable handoff');
    hostLive = false;
    nodeHarvest(d);
    nodeHarvest(d);
    nodePlace(d);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const handoffs = events.filter(e => e.kind === 'immune-handoff');
    if (handoffs.length !== 1 || handoffs[0]?.antigen !== 'host.dead-but-ready' || handoffs[0]?.reason !== 'Physical Windows host unreachable; old body not confirmed stopped' || signals.join(',') !== 'OP') return simWorldFailure(`physical Windows detection missing or duplicated: ${JSON.stringify(handoffs)}`);
    if (launches.length !== 0 || readLedger(d).goals.G1?.status !== 'placed') return simWorldFailure('unconfirmed old body was replaced');
    const immune = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/immune.yaml'), 'utf8'));
    if (immune.antigens.find((r: { id: string }) => r.id === 'host.dead-but-ready')?.owner !== 'GUARDIAN') return simWorldFailure('liaison owner is not GUARDIAN');
    ctx.recorder.event('physical-host-signal', { antigen: 'host.dead-but-ready', host: down, replacement: 'held' });
    return { ok: true };
  },
}];
