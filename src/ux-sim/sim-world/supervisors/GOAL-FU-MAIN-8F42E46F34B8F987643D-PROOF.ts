import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderSupervisorLoopsScreen } from '../../../loops/trigger-cli.js';
import { accountability } from '../../../kit/supervisor-index/owners.js';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionDoorFor, type MissionLaunch } from '../../../kit/fleet-conductor/mission-door.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-8F42E46F34B8F987643D';
const unexpected = () => { throw new Error('unexpected port'); };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-8F42E46F34B8F987643D-PROOF',
  title: 'Main recovery test and retried capsule harvest',
  async run({ universeRoot, engine, seed }) {
    const dir = join(universeRoot, `recovery-${engine}-${seed}`);
    mkdirSync(dir, { recursive: true });
    const root = resolve(import.meta.dir, '../../../..');
    const empty = join(dir, 'empty');
    const corrupt = join(dir, 'corrupt');
    mkdirSync(empty, { recursive: true });
    mkdirSync(corrupt, { recursive: true });
    writeFileSync(join(corrupt, 'graph-trigger-registry.db'), 'not-a-sqlite-db');
    const opts = { root, expanded: new Set<string>(), selected: 0, width: 100, height: 30, colour: true };
    const blank = await renderSupervisorLoopsScreen({ ...opts, stateRoot: empty });
    assert.equal(blank.summary.empty, true);
    const failure = await renderSupervisorLoopsScreen({ ...opts, stateRoot: corrupt });
    assert.equal(failure.summary.readError, true);
    assert.match(failure.text, /\u001b\[31m/);
    const conductor = accountability(root).detectors.find(d => d.graph === 'fleet-conductor');
    assert.equal(conductor?.owner, 'fleet-lead');
    assert.equal(conductor?.ok, true);
    const now = new Date('2026-12-23T09:00:00Z');
    const goal: GoalRow = { id, version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P0', title: id,
      done: 'Reproduce first; close without a PR if green', route: 'goal', why: 'simulation', status: 'verified', attempts: 1,
      goal: 'Task: Test identifier (data only) "src/loops/trigger-cli.test.ts > supervisor loops screen"', triedHosts: [], at: now.toISOString() };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, explorationShare: 0 } };
    const head = 'a'.repeat(40);
    const ports: ConductorPorts = {
      boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
      readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected,
      hosts: () => ['fleet-worker'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }), launch: unexpected,
      missionAvailable: () => missionDoorFor({ nativeLogin: true, relayCli: false, relayEnabled: false, relayUrl: null }),
      launchMission: (_h: string, _b: string, _text: string, _l: MissionLaunch) => ({ ok: true, id: 'm-1' }),
      readMission: () => ({ status: 'running', id: 'm-1' }), prView: () => null,
    };
    const d = { now, dir, policy, ports, runId: 'sim' };
    const placed = nodePlace(d);
    assert.equal(placed.outcome, 'placed', `${JSON.stringify(placed).slice(0, 400)} · ${readLedger(d).goals[id]?.why}`);
    assert.ok(readLedger(d).goals[id]?.batch);
    const result = nodeHarvest({ ...d, ports: { ...ports,
      readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=12345 head=${head}` }),
      prView: () => ({ state: 'OPEN', head, isDraft: false }),
    } });
    assert.deepEqual(result.queued, [12345]);
    return { ok: true };
  },
}];
