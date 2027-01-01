import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runSimKit } from '../../ux-sim/simkit/run.js';
import { makeMissionShipper } from '../../llm/brain-relay/mission-shipping.js';
import { loadShipToHqPolicy } from '../../worker/capsule-ship-to-hq.js';
import { parseFleetConductorPolicyText } from './index.js';
import { fleetConductorPolicyPath, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type BatchRow, type ConductorPorts, type GoalRow } from './graph-nodes.js';
import { missionDoorFor, relayPreparationFor, type MissionLaunch } from './mission-door.js';

const scenarios = [
  { name: 'leased subagent overrides capsule preference', native: true, repair: true, missionAgent: 'fixture-brain', door: 'native', reason: 'Codex and GitHub authenticated' },
  { name: 'fixed worker ships through HQ', door: 'relay', reason: 'worker supports HQ relay and HQ is serving' },
  { name: 'authenticated worker uses Codex', native: true, door: 'native', reason: 'Codex and GitHub authenticated' },
  { name: 'missing relay falls back once across ticks', relayDown: true, reason: 'HQ relay is not serving' },
  { name: 'lease refusal falls back once across ticks', leaseRefused: true, reason: 'HQ relay lease renewal failed' },
  { name: 'failed probe falls back once across ticks', probeFailed: true, reason: 'guardian capability view unavailable' },
  { name: 'fleet relay quota includes other host classes', quota: true, reason: 'worker supports HQ relay and HQ is serving' },
  { name: 'native repair can run on a preemptible worker', native: true, spot: true, repair: true, door: 'native', reason: 'Codex and GitHub authenticated' },
  { name: 'native repair runs on a preemptible worker with mission_relay off', native: true, spot: true, repair: true, relayOff: true, door: 'native', reason: 'Codex and GitHub authenticated' },
  { name: 'repair stays on the capsule path', repair: true, reason: 'worker supports HQ relay and HQ is serving' },
] as const;

test('conflicting GitHub login evidence is not recorded as a usable native capability', () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-native-contradiction-'));
  try {
    const dir = join(root, 'state', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-07T00:25:00Z'), id = 'EDIT';
    const goal: GoalRow = { id, title: id, goal: 'Task: synthetic work', version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [] }; // 출처: 내부 문서 `WORKER-CONTRACT` · a fresh goal has no attempts
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
    const loaded = loadFleetConductorPolicy(), policy = { ...loaded, yield: { ...loaded.yield, explorationShare: 0.05 } };
    const ports = { hosts: () => ['synthetic'], preemptible: () => false, githubLogin: () => false,
      missionAvailable: () => ({ door: 'native', why: 'synthetic capability' }),
      launchMission: () => ({ ok: true, id: 'synthetic' }), accountPin: () => ({ account: null, why: 'synthetic' }),
      launch: () => ({ ok: true, detail: 'synthetic' }) } as unknown as ConductorPorts;
    const d = { dir, now, policy, ports, runId: 'sim' };
    nodePlace(d);
    const batch = Object.values(readLedger(d).batches)[0];
    expect(batch?.executionPath).toBe('capsule');
    expect(batch?.missionCapability).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const scenario of scenarios) test(scenario.name, async () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-mission-door-'));
  try {
    // Placement opens the canary ledger two levels above the conductor directory.
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const host = 'fleet-worker';
    const spot = 'spot' in scenario;
    const hostClass = spot ? 'spot' : 'local';
    const now = new Date('2026-12-07T00:25:00Z');
    const at = now.toISOString();
    const loaded = loadFleetConductorPolicy();
    // forcedCapsule true = the capsule fallback these door scenes pin (FLEET-ROUTE-MISSION-FIRST turns it off in policy — the held
    // goal is that cell's scene: src/ux-sim/sim-world/fleet/fleet-route-mission-first.ts)
    const policy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0, relayMissionsMax: 1, forcedCapsule: true, missionRelay: !('relayOff' in scenario) } }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
    const repair = 'repair' in scenario;
    const goal: GoalRow = {
      ...('missionAgent' in scenario ? { missionAgent: scenario.missionAgent } : {}),
      id: repair ? 'LAND-REPAIR-38' : 'EDIT', title: 'Edit', version: 'sim',
      kind: repair ? 'land-repair' : 'implement', world: 'ops', priority: 'P0', route: 'goal',
      done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], // source: R-TST36, initial goal row in nodeRoute
      goal: 'Verify and commit; push `git push -u origin edit`; `gh pr create --draft`.',
    };
    const placedRelay: BatchRow = {
      id: 'busy', host: 'other-worker', goals: [], at, state: 'placed', account: null,
      executionPath: 'mission', missionDoor: 'relay', hostClass: 'spot',
    };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
      goals: { [goal.id]: goal }, batches: 'quota' in scenario ? { busy: placedRelay } : {},
    }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({
      run: 'sim-run', paths: { local: {}, spot: {}, [hostClass]: { [goal.kind]: goal.missionAgent ? 'capsule' : 'mission' } }, limited: {},
    }));

    const relayUrl = 'http://relay.example';
    let probes = 0;
    let leases = 0;
    const capsuleLaunches: string[] = [];
    let launched: { launch: MissionLaunch; goalText: string; repairPr: number | null } | undefined;
    const unexpected = () => { throw new Error('Unexpected conductor port in placement simulation'); };
    const ports: ConductorPorts = {
      boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
      readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected,
      // FLEET-NO-PUSH-FOREIGN-PR: the repaired PR is the fleet's own branch (a foreign PR is a proposal · foreign-pr.sim.test.ts)
      prView: () => repair ? { state: 'OPEN', isDraft: false, head: 'a'.repeat(40), branch: 'fleet/land-repair-land-repair-38', title: 'fleet: Edit', labels: [] } : null,
      prReady: unexpected, mail: unexpected,
      hosts: () => [host],
      preemptible: () => spot,
      missionAvailable: () => {
        probes++;
        if ('probeFailed' in scenario) throw new Error('SSH failed');
        return missionDoorFor({ nativeLogin: 'native' in scenario, relayCli: true, relayEnabled: policy.yield.missionRelay,
          relayUrl: 'relayDown' in scenario ? null : relayUrl });
      },
      prepareRelayMission: () => {
        leases++;
        return 'leaseRefused' in scenario
          ? { ok: false, why: 'HQ relay lease renewal failed' }
          : { ok: true, url: relayUrl };
      },
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host: string, batch: string) => { capsuleLaunches.push(batch); return { ok: true, detail: 'started' }; },
      readMission: () => ({ status: 'running', id: 'test-mission' }),
      launchMission: (_host: string, _batch: string, goalText: string, launch: MissionLaunch, repairPr: number | null) => {
        launched = { launch, goalText, repairPr };
        return { ok: true, id: 'test-mission' };
      },
    };
    const d = { now, dir, policy, ports, runId: 'sim-run' };
    expect(nodePlace(d).outcome).toBe('placed');
    if (!repair) expect(existsSync(join(root, 'fleet-canary.sqlite'))).toBe(true);
    const ledger = readLedger(d);
    const batch = ledger.batches[ledger.goals[goal.id]!.batch!]!;
    expect(batch.hostClass).toBe(hostClass);

    if ('door' in scenario) {
      expect(batch).toMatchObject({ executionPath: 'mission', missionDoor: scenario.door });
      expect(batch.missionCapability).toBe(scenario.door);
      expect(capsuleLaunches).toHaveLength(0);
      if (scenario.door === 'native') {
        expect(launched).toEqual({
          launch: { agent: 'missionAgent' in scenario ? scenario.missionAgent : 'codex' },
          goalText: expect.stringContaining(repair ? 'Repair PR #38.' : 'git push -u origin edit'),
          repairPr: repair ? 38 : null,
        });
        expect(leases).toBe(0);
      } else {
        expect(leases).toBe(1);
        expect(batch.relayBackend).toBeTruthy();
        expect(launched).toEqual({ launch: { agent: 'acp-hq-relay', relayUrl, backend: batch.relayBackend }, goalText: expect.stringContaining('commit only'), repairPr: null });
        expect(launched!.goalText).not.toContain('git push -u origin edit');
        const peer = '100.64.0.7';
        const head = '9'.repeat(40);
        const url = 'https://github.example/team/project/pull/73';
        const ship = makeMissionShipper({
          hosts: () => [{ host, state: 'active', hq: false, preemptible: false }],
          peers: async () => [{ hostName: host, ips: [peer], dnsName: 'fixed-worker.example', online: true }],
          launch: async input => {
            expect(input).toMatchObject({ host, expectedHead: head });
            return { url, head };
          },
        });
        const goalId = 'b2cc5543-a693-4ba1-8412-8a26768aa057';
        const { branchPrefix } = loadShipToHqPolicy(join(import.meta.dir, '../../../graphs/policies/worker-fleet.yaml'));
        const result = await ship(peer, { host, goalId, branch: branchPrefix + goalId, expectedHead: head, title: 'Edit', body: 'Verified.' }, new AbortController().signal);
        expect(result).toEqual({ ok: true, url, head });
        if (!result.ok) throw new Error('Expected HQ shipment');
        const harvested = nodeHarvest({ ...d, ports: {
          ...d.ports,
          readMission: () => ({ status: 'done', summary: `${result.url} · ${result.head}\n\nVerified.` }),
          prView: () => ({ state: 'OPEN', head, isDraft: true }),
        } });
        expect(harvested.queued).toEqual([73]);
        expect(readLedger(d).batches[batch.id]!.produced).toEqual({ EDIT: 'pr:73' });
      }
    } else {
      expect(batch).toMatchObject({ executionPath: 'capsule' });
      expect(batch.missionCapability).toBe('quota' in scenario || repair ? 'relay' : undefined);
      expect(launched).toBeUndefined();
      expect(leases).toBe('leaseRefused' in scenario ? 1 : 0);
      if (!('quota' in scenario) && !repair) {
        // A different goal reaches the same free host on the next tick of this run.
        batch.state = 'harvested';
        ledger.goals.EDIT!.status = 'done';
        ledger.goals.NEXT = { ...goal, id: 'NEXT', status: 'verified' };
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
        expect(nodePlace({ ...d, now: new Date('2026-12-07T00:26:00Z') }).outcome).toBe('placed');
        expect(capsuleLaunches).toHaveLength(2);
        expect(readLedger(d).missionDoors?.hosts[host]).toEqual({ door: 'none', why: scenario.reason });
        expect(leases).toBe('leaseRefused' in scenario ? 1 : 0);
      }
    }
    expect(probes).toBe(1);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const door = 'door' in scenario ? scenario.door : 'quota' in scenario || repair ? 'relay' : 'none';
    expect(events.filter(event => event.kind === 'mission-door')).toEqual([
      expect.objectContaining({ host, door, why: scenario.reason }),
    ]);
    if ('quota' in scenario) {
      expect(events).toContainEqual(expect.objectContaining({ kind: 'execution-inspector', door: 'relay', limited: true, why: 'relay quota' }));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('mission_relay takes precedence and the legacy key remains a fallback', () => {
  const text = readFileSync(fleetConductorPolicyPath(), 'utf8');
  const read = (yaml: string) => parseFleetConductorPolicyText(yaml, doc => doc);
  expect(parse(text).yield.mission_relay).toBe(true);
  expect(read(text.replace('mission_relay: true', 'spot_mission_relay: true')).yield.missionRelay).toBe(true);
  expect(read(text.replace('mission_relay: true', 'spot_mission_relay: true\n  mission_relay: false')).yield.missionRelay).toBe(false);
});

// BRAIN-RELAY-SOURCE-MISSING (12-08 live): 12 spot hosts got `relay-lease ok:false — brain-relay: source-missing` (no relay token on
// HQ) and, once it was stored, the mission door's renewal still refused every spot (`not-allowlisted` — a spot is never in the static
// allow-list). The guardian's onboarding lease is the spot's relay token; the door now rides it while it outlives the mission.
test('spot relay mission rides the guardian onboarding lease when the renewal is refused', () => {
  const nowMs = Date.parse('2026-12-08T00:30:00Z');
  const needMs = loadFleetConductorPolicy().yield.missionDeadlineMin * 60_000;
  const host = 'spot-aws-12080009-a5cc397a';
  const lease = (over: Partial<{ id: string; target: string; expiresAt: string; revokedAt: string; revokePending: boolean }> = {}) =>
    ({ id: 'brain-relay', target: host, expiresAt: '2026-12-09T00:30:00Z', ...over });
  const base = { url: 'http://relay.example', renewed: false, item: 'brain-relay', host, nowMs, needMs };
  expect(relayPreparationFor({ ...base, leases: [lease()] })).toEqual({ ok: true, url: 'http://relay.example' });
  expect(relayPreparationFor({ ...base, renewed: true, leases: [] })).toEqual({ ok: true, url: 'http://relay.example' });
  const refused = { ok: false, why: 'HQ relay lease renewal failed' } as const;
  expect(relayPreparationFor({ ...base, leases: [] })).toEqual(refused);
  expect(relayPreparationFor({ ...base, leases: [lease({ expiresAt: new Date(nowMs + needMs - 1).toISOString() })] })).toEqual(refused);
  expect(relayPreparationFor({ ...base, leases: [lease({ revokedAt: '2026-12-08T00:00:00Z' })] })).toEqual(refused);
  expect(relayPreparationFor({ ...base, leases: [lease({ revokePending: true })] })).toEqual(refused);
  expect(relayPreparationFor({ ...base, leases: [lease({ target: 'spot-other' })] })).toEqual(refused);
  expect(relayPreparationFor({ ...base, leases: [lease({ id: 'openrouter' })] })).toEqual(refused);
  expect(relayPreparationFor({ ...base, url: null, renewed: true, leases: [lease()] })).toEqual({ ok: false, why: 'HQ relay is not serving' });
});

test('exploration_share=0 does not stop capsules when mission ports or execution plan are absent', () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-capsule-no-ports-'));
  try {
    const now = new Date('2026-12-23T12:00:00Z');
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, explorationShare: 0, forcedCapsule: false } };
    const mkGoal = (id: string): GoalRow => ({
      id, title: id, goal: 'Task: synthetic work', version: 'sim', kind: 'implement', world: 'fleet',
      priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [],
    });

    // 1. Without missionAvailable / launchMission ports (capsule-only rig), placement and launch stay on capsule.
    const noPortsDir = join(root, 'no-ports', 'fleet-conductor');
    mkdirSync(noPortsDir, { recursive: true });
    writeFileSync(join(noPortsDir, 'ledger.json'), JSON.stringify({ goals: { CAP1: mkGoal('CAP1') }, batches: {}, pregates: {} }));
    const capLaunches: string[] = [];
    const noPorts = {
      hosts: () => ['cap-host'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host: string, batch: string) => { capLaunches.push(batch); return { ok: true, detail: 'sim' }; },
    } as unknown as ConductorPorts;
    const d1 = { dir: noPortsDir, now, policy, ports: noPorts, runId: 'sim-1' };
    nodePlace(d1);
    const b1 = Object.values(readLedger(d1).batches)[0];
    expect(capLaunches.length).toBe(1);
    expect(b1?.executionPath).toBe('capsule');

    // 2. With mission ports present but no execution plan for this runId, placement does not hold without reading the door.
    const noPlanDir = join(root, 'no-plan', 'fleet-conductor');
    mkdirSync(noPlanDir, { recursive: true });
    writeFileSync(join(noPlanDir, 'ledger.json'), JSON.stringify({ goals: { CAP2: mkGoal('CAP2') }, batches: {}, pregates: {} }));
    const planLaunches: string[] = [];
    const withPorts = {
      hosts: () => ['door-host'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
      missionAvailable: () => ({ door: 'none', why: 'sim' }),
      launchMission: () => ({ ok: true, id: 'm1' }),
      launch: (_host: string, batch: string) => { planLaunches.push(batch); return { ok: true, detail: 'sim' }; },
    } as unknown as ConductorPorts;
    const d2 = { dir: noPlanDir, now, policy, ports: withPorts, runId: 'sim-2' };
    nodePlace(d2);
    const b2 = Object.values(readLedger(d2).batches)[0];
    expect(planLaunches.length).toBe(1);
    expect(b2?.executionPath).toBe('capsule');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('post-land zero exploration scene remains green', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fleet-zero-scene-'));
  try {
    const result = await runSimKit({ ref: 'land/GOAL-POST-LAND-CORE-51698-PROOF', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);

test('zero exploration preserves split retry placement and child harness launch', () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-split-zero-'));
  try {
    const dir = join(root, 'state', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T12:00:00Z');
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, explorationShare: 0, forcedCapsule: false } };
    const goal: GoalRow = { id: 'SPLIT', title: 'SPLIT', goal: 'Task: synthetic work', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 1, splitTried: now.toISOString(), at: now.toISOString(), triedHosts: [] };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { SPLIT: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
    const launches: Array<{ kind: string; goals: any[] }> = [];
    const ports = { hosts: () => ['worker'], preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
      missionAvailable: () => ({ door: 'native', why: 'sim' }), launchMission: () => ({ ok: true, id: 'mission' }),
      launch: (_host: string, _batch: string, goals: any[], _env: unknown, kind: string) => { launches.push({ kind, goals }); return { ok: true, detail: 'sim' }; },
    } as unknown as ConductorPorts;
    const deps = { dir, now, policy, ports, runId: 'sim' };
    nodePlace(deps); nodePlace(deps);
    const batches = Object.values(readLedger(deps).batches);
    expect(batches.length).toBe(1);
    expect(batches[0]?.executionPath).toBe('capsule');
    expect(launches.length).toBe(1);
    expect(launches[0]?.kind).toBe('child-harness');
    expect(launches[0]?.goals[0]?.pastFailures).toBe(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
