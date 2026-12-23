import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deriveHostsFromWorldLedger } from '../../../els/hosts.js';
import { GUARDIAN_SPOT_NOTE, resolveFacts } from '../../../kit/resource-facts/facts.js';
import { loadHandSpawnPolicy } from '../../../kit/hand-spawn/index.js';
import { convergeSnapshotPath, runHandConvergeTick } from '../../../kit/hand-spawn/converge-tick.js';
import { spawnLive, stopHand, type PaneRow, type SpawnDeps } from '../../../kit/hand-spawn/live.js';
import { handCandidates } from '../../../kit/hand-spawn/placement.js';
import { batchHostFromFact, hostBatchRoom, liveDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetResourceRoom, typecheckKeepGb } from '../../../kit/gate-desk/placement.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { spotAskPath } from '../../../res-graphs/kpi-capacity.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const scene = 'supervisors/GOAL-SPOT-HAND-FLEET-BODY-PROOF';
const write = (path: string, value: unknown) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
};

test(scene + ' · full local → relay hand and second batch → confirmed reclaim releases cell before replacement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'body-'));
  try {
    const now = new Date(), at = now.toISOString();
    const [local, first, next] = ['a', 'b', 'c'].map(id => id + '-' + process.pid) as [string, string, string];
    const passed = ['work_tree', 'git_identity', 'eln_version'];
    const facts = resolveFacts({ now, ledger: null, policy: { hosts: {
      [first]: { note: GUARDIAN_SPOT_NOTE, preemptible: true, spotProfile: { ramGiB: 30, tailnetIp: '100.70.0.2' } },
      [next]: { note: GUARDIAN_SPOT_NOTE, preemptible: true, spotProfile: { ramGiB: 30, tailnetIp: '100.70.0.3' } },
    } }, actors: [local, first, next].map(host => ({
      host, id: 'host:' + host, kind: 'host', state: 'ready', declaredState: 'on', reason: null,
      meta: { roles: ['hand'], tags: host === local ? [] : ['role:els'], health: 'healthy', registryHealth: 'ready', ncpu: 8, memAvailGb: 21,
        load1: host === local ? 80 : 0, factsAt: at, readiness: { at, verdict: 'ready', failed: [],
          passed: host === local ? [...passed, 'gh', 'codex'] : passed } },
    })) });
    const hosts = facts.hosts, spot = hosts.find(h => h.host === first)!;
    expect(handCandidates([spot]).eligible).toEqual([first]);
    expect(handCandidates([{ ...spot, roles: [] }]).eligible).toEqual([]);
    expect(handCandidates([{ ...spot, readiness: { ...spot.readiness!, passed: ['work_tree'] } }]).eligible).toEqual([]);
    const peers = deriveHostsFromWorldLedger({ stateRoot: root, facts, syncFile: true }).hosts;
    expect(peers.map(p => p.name)).toEqual([first, next]);
    expect(deriveHostsFromWorldLedger({ stateRoot: root, facts: { ...facts, hosts: [] } }).hosts).toEqual([]);
    const fleet = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } });
    // Exercise live admission with measured relay capacity and a recorded running body.
    const readiness = { ...spot.readiness!, passed: [...passed, 'base', 'impl_role', 'worker_identity', 'relay_status', 'data_disk'] };
    const bodyGb = loadReadinessContract().placement!.actions['fleet-goal']!.body_gib!['child-harness']!;
    // a0d163a11a (#50901): placement requires measured diskFreeMb above the disk floor.
    const relay = { ...spot, readiness, capability: healMeasurements(readiness, null), loadAt: at,
      memAvailGb: typecheckKeepGb(spot) + 2 * bodyGb, diskFreeMb: 200 * 1024 };
    const inputs = { facts: [relay], evidence: [relay], slots: null };
    const admitted = hostBatchRoom({ ...fleet, ports: { ...fleet.ports, missionAvailable: undefined,
      resourceRoom: (h, n, body, bodies) => fleetResourceRoom(h, n, body, +now, root, inputs, { event() {} }, bodies) } },
      { batches: { active: { id: 'active', host: first, at, state: 'placed', goals: [scene], account: null, resourceBody: 'child-harness' } } }, first);
    expect([admitted.cap, admitted.placed, admitted.left]).toEqual([2, 1, 1]);

    // Keep both CPU and spot RAM checks for the injected batch-facts path.
    const room = (preemptible: boolean) => hostBatchRoom({ ...fleet, ports: { ...fleet.ports,
      resourceRoom: undefined, preemptible: () => preemptible, batchHost: () => batchHostFromFact(spot) } },
      { batches: { active: { id: 'active', host: first, at, state: 'placed', goals: [scene], account: null } } }, first);
    // 출처: #45352 batch room extended by graphs/policies/resource-readiness.yaml placement.actions.fleet-goal.spot_gib_per_batch · 30 GiB / 15 GiB leaves one batch after the active batch.
    expect(room(true)).toEqual({ cap: 2, placed: 1, left: 1 });
    // 출처: #45352 batch room extended by graphs/policies/resource-readiness.yaml placement.actions.fleet-goal.cores_per_batch · eight cores fit one CPU-sized batch.
    expect(room(false)).toEqual({ cap: 1, placed: 1, left: 0 });

    const policy = loadHandSpawnPolicy();
    const model = Object.keys(policy.models).find(m => policy.models[m]?.runtime === 'eln')!;
    const events: string[] = [];
    const panes: PaneRow[] = [];
    const seat = 'HAND-' + process.pid;
    const fail = (): never => { throw Error('unexpected I/O'); };
    const registry: { address: string; host: string; target: string }[] = [];
    const deps: SpawnDeps = {
      now: () => +now, panes: async () => panes, log: () => {}, sleep: async () => {}, hqSsh: () => local, hqSeatsRoot: () => root,
      gateDomain: () => undefined, elsBin: '', elnBin: '', readScreen: async () => null, screenClass: fail, paceById: fail, codexAccountOrder: fail,
      elsTarget: h => peers.some(p => p.name === h), handRelay: () => ({ url: 'https://relay.invalid', backend: 'sim', why: '' }),
      registry: { rows: () => registry, bind(address, host, target) {
        registry.push({ address, host, target });
        events.push(host);
      }, remove: () => { registry.pop(); events.push('removed'); } },
      federation: { read: () => null, write: fail, lint: fail },
      workEvents: () => [{ seat, event: 'claimed', ts: at, cell: scene }],
      releaseCell: async (_, cell) => { events.push(cell); return 'released'; },
      run(argv, stdin) {
        const ok = (stdout: string) => ({ status: 0, stderr: '', stdout });
        if (stdin?.includes('HANDSPAWN-PROBE')) return ok('HANDSPAWN-PROBE ' + JSON.stringify({
          home: '/sim', platform: 'linux', eln: true, cores: 8, memMb: 30720, shellKeyEnv: [] }));
        if (stdin?.includes('HANDSPAWN-PREP-OK')) return ok('HANDSPAWN-PREP-OK');
        if (argv.includes('cat')) return ok('ok');
        if (argv[1] === 'do') return ok('');
        if (argv[1] !== 'new') return fail();
        const host = argv[argv.indexOf('--host') + 1]!;
        panes.push({ host, seat, address: host + ':p', working: true, kind: 'eln' });
        return ok(JSON.stringify({ address: 'p' }));
      },
    };
    const refused = await spawnLive({ host: first, model }, { deps: { ...deps, handRelay: undefined }, hosts });
    expect(refused.outcome).toBe('refused');
    expect(events).toEqual([]);
    const tick = () => runHandConvergeTick({ stateRoot: root, healthRoot: root, spotRoot: root, hosts: () => hosts,
      now: deps.now, panes: deps.panes, federation: deps.federation, desired: () => 1, weights: () => ({ [model]: 1 }),
      openCell: fail, stop: name => stopHand({ seat: name }, policy, deps),
      spawn: async host => {
        const r = await spawnLive({ host, model, name: seat, claimWaitMin: 0 }, { deps, hosts });
        expect(r.launch).toContain('hq:sim');
        return r;
      } });
    expect((await tick()).spawned).toHaveLength(1);
    write(join(root, 'spot-workers/fleet.json'), { workers: [{ host: first, state: 'gone' }] });
    expect((await tick()).harvested).toEqual([]); // A live pane wins over a stale terminal row.
    panes.length = 0;
    expect((await tick()).harvested).toEqual([seat]);
    expect(events).toEqual([first, scene, 'removed', next]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test(scene + ' · hand shortage plus fleet ask share relay slots and stale hand demand expires', async () => {
  const root = mkdtempSync(join(tmpdir(), 'demand-'));
  const w = spotWorld(root, { stageSlots: () => ({ stages: { impl: { queueDepth: 0 } } }), relayRoom: async () => ({ slots: 4 }) });
  try {
    w.setPressure(false);
    const handSnapshot = convergeSnapshotPath(root);
    const d = w.deps();
    write(handSnapshot, { at: d.now, desired: 3, handHosts: ['occupied'] });
    write(spotAskPath(w.root), { stage: 'impl', extra: 1, until: new Date(+d.now + 86400000) });
    const tick = async () => {
      await w.walk('guardian-spot-workers', { ...w.deps(), handSnapshot });
      return w.events().filter(e => e.kind === 'spot-forecast' && e.stage === 'impl').at(-1);
    };
    expect(await tick()).toMatchObject({ forecast: 5, hands: 2, servable: 4, workers: 2 });
    expect(w.fleet().workers.map(r => r.stage)).toEqual(['impl', 'impl']);
    w.tick(d.policy.launchWhen.maxFactAgeMin + 1);
    expect(await tick()).toMatchObject({ forecast: 3, hands: 0, workers: 1 });
  } finally { w.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
});
