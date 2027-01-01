import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor } from '../../../kit/fleet-conductor/mission-door.js';
import type { SimWorldScenario } from '../types.js';

const at = '2026-12-22T00:00:00.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-FULL-BY-THE-RELAY',
  title: 'Relay refusals block placement until they stop',
  async run(ctx) {
    const oldState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      const root = join(ctx.universeRoot, 'relay-full');
      const dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const goal: GoalRow = { id: 'CELL', title: 'Cell', version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Implement and commit.' };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { CELL: goal }, batches: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
      const loaded = loadFleetConductorPolicy();
      const policy = { ...loaded, yield: { ...loaded.yield, explorationShare: 0, relayMissionsMax: 20, forcedCapsule: false, missionRelay: true } };
      const relay = { ...RELAY_OFF, enabled: true, order: ['sim'], backends: { sim: { id: 'sim', route: 'sim', payer: 'sim', enabled: true, maxSessions: 8 } } };
      let launches = 0;
      const unexpected = () => { throw new Error('Unexpected placement port'); };
      const ports = {
        boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
        readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected,
        prView: () => null, hosts: () => ['worker'], preemptible: () => false,
        relaySeats: () => ({ policy: relay, errors: [] }),
        missionAvailable: () => missionDoorFor({ nativeLogin: false, relayCli: true, relayEnabled: true, relayUrl: 'http://relay.invalid' }),
        prepareRelayMission: () => ({ ok: true, url: 'http://relay.invalid' }),
        accountPin: () => ({ account: null, why: 'fixture' }),
        launch: () => { launches++; return { ok: true, detail: 'started' }; },
        launchMission: () => { launches++; return { ok: true, id: 'fixture-mission' }; },
        readMission: () => ({ status: 'running', id: 'fixture-mission' }),
      } as unknown as ConductorPorts;
      const d = { dir, now: new Date(at), policy, ports, runId: 'sim' };
      const tick = () => { nodePlace(d); return [launches, readLedger(d).goals.CELL!.status]; };
      mkdirSync(join(root, 'brain-relay'), { recursive: true });
      const samples = (counts: number[]) => writeFileSync(join(root, 'brain-relay', 'capacity.json'), JSON.stringify(counts.map((n, i) => ({
        at: Date.parse(at) - (counts.length - 1 - i) * 60_000,
        backends: [{ backend: 'sim', payer: 'sim', inUse: 8, max: 8, coolingDownSec: 0, active: true, refusedSaturated: n, paceFactor: 1 }],
      }))));
      samples([107, 92]);
      const blocked = tick();
      const repeated = tick();
      samples([92, 0]);
      const recovered = tick();
      const after = tick();
      const observed = { blocked, repeated, recovered, after };
      const expected = { blocked: [0, 'verified'], repeated: [0, 'verified'], recovered: [1, 'placed'], after: [1, 'placed'] };
      ctx.recorder.event('relay-refusals-placement', { observed, expected });
      return JSON.stringify(observed) === JSON.stringify(expected)
        ? { ok: true } : { ok: false, diff: `Expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    }
  },
}];
