import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { fleetResourceRoom, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { loadFleetConductorPolicy, hostBatchRoom, nodePlace, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionPad } from '../../../kit/fleet-conductor/mission-pad.js';
import { proofRequestPath } from '../../../kit/fleet-conductor/spot-proof.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export function resourceScene(root: string, edge: 'ready' | 'withdraw' | 'stale', enabled = true) {
  const now = Date.now(), at = new Date(now).toISOString();
  const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
    // B-MISSION + B-FLEET observations; spot data_disk uses root_disk + root_scratch.
    passed: ['base', 'work_tree', 'eln_version', 'git_identity', 'codex', 'codex_mirror',
      'gh', 'gh_auth', 'mission_launch', 'impl_role', 'worker_identity', 'root_disk',
      'root_scratch', 'repo_fresh', 'relay_status', 'pty_spawn'] };
  const fact: HostFact = { host: crypto.randomUUID(), roles: ['hand'], paid: true, paidApproved: true, preemptible: true,
    // 1ed4417f02 reserves RAM for type checks; leave enough to distinguish all three body costs.
    hq: false, health: 'healthy', priority: 0, ncpu: 16, load1: 0, loadAt: at, memAvailGb: 54,
    diskFreeMb: 65536, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null) };
  let current = fact;
  const room = (body: 'child-harness' | 'codex-mission' | 'ta-pod') => fleetResourceRoom(current.host, 0, body, now, root,
    { facts: [current], evidence: [current], slots: null }, { event() {} });
  assert.ok(room('child-harness').cap > room('codex-mission').cap);
  assert.ok(room('codex-mission').cap > room('ta-pod').cap);
  assert.equal(fleetResourceRoom(fact.host, 2, 'child-harness', now, root,
    { facts: [fact], evidence: [fact], slots: null }, { event() {} }, ['ta-pod', 'ta-pod']).left, 0);
  assert.equal(missionPad(current, true, 'http://synthetic-relay', now).door, 'native');
  const relayOnly = { ...(fact.capability as Record<string, unknown>) };
  delete relayOnly.codex_mirror;
  assert.equal(missionPad({ ...fact, capability: relayOnly }, true, 'http://synthetic-relay', now).door, 'relay');
  if (edge === 'withdraw') current = { ...fact, capability: { ...healMeasurements(readiness, null),
    work_tree: { ok: false, at, last_pass: null, probe: 'probeWorkTree', detail: 'withdrawn' } } };
  if (edge === 'stale') current = { ...fact, loadAt: new Date(now - 24 * 60 * 60_000).toISOString() };
  const dir = join(root, edge);
  mkdirSync(dir, { recursive: true });
  const goal = { id: 'SYNTHETIC-CELL', version: 'v', kind: 'implement', world: 'ops', priority: 'P0', title: 'Synthetic',
    done: 'Synthetic proof', route: 'goal', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Synthetic work' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {}, pregates: {} }));
  let launches = 0;
  const visible = () => enabled ? current : fact; // Mutation: freeze guardian evidence at the previous tick.
  const ports: Partial<ConductorPorts> = {
    hosts: (_purpose, request) => request ? gatePlacement(now, { event() {} }, root,
      { facts: [visible()], evidence: [visible()], slots: null })({ ...request, purpose: 'ta-launch', kind: 'fleet-batch', body: 'child-harness' }) : [fact.host],
    resourceRoom: (host, inflight, body, bodies) => fleetResourceRoom(host, inflight, body, now, root,
      { facts: [visible()], evidence: [visible()], slots: null }, { event() {} }, bodies),
    preemptible: () => true, accountPin: () => ({ account: null, why: 'synthetic' }),
    launch: () => { launches++; return { ok: true, detail: 'synthetic launch' }; },
  };
  const deps: ConductorDeps = { dir, ports: ports as ConductorPorts, policy: loadFleetConductorPolicy(), now: new Date(now), runId: edge };
  if (enabled) assert.equal(hostBatchRoom(deps, { batches: {} }, fact.host).cap,
    edge === 'ready' ? room('child-harness').cap : 0, 'fleet room must come from guardian');
  nodePlace(deps);
  assert.equal(launches, edge === 'ready' ? 1 : 0, 'the next fleet tick obeys guardian evidence');
  if (edge === 'withdraw') assert.equal(missionPad(current, true, 'http://synthetic-relay', now).door, 'none');
}
/** 12-23 17:51: the request stood, and the room question refused the spot for the role it was about to prove. */
function firstProof(root: string, door: boolean) {
  const now = Date.now(), at = new Date(now).toISOString(), asked = 'spot-asked', peer = 'spot-peer', dir = join(root, 'proof');
  const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
    passed: ['base', 'work_tree', 'eln_version', 'git_identity', 'codex', 'codex_mirror', 'gh', 'gh_auth', 'mission_launch', 'impl_role',
      'worker_identity', 'root_disk', 'root_scratch', 'repo_fresh', 'relay_status', 'pty_spawn'] };
  const fact = (host: string): HostFact => ({ host, roles: ['gate', 'test'], paid: true, paidApproved: true, preemptible: true, hq: false, health: 'healthy',
    priority: 0, ncpu: 16, load1: 0, loadAt: at, memAvailGb: 60, diskFreeMb: 65536, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null) });
  const facts = [asked, peer].map(fact), inputs = { facts, evidence: facts, slots: null };
  mkdirSync(dir, { recursive: true });
  const goal = { id: 'SYNTHETIC-CELL', version: 'v', kind: 'implement', world: 'ops', priority: 'P0', title: 'Synthetic',
    done: 'Synthetic proof', route: 'goal', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Synthetic work' };
  // 12-23 19:24: the goal given to the first proof had stopped before and asked to be split in four, so the image got no proof.
  const claims = (n: number) => ({ contract: { contract: 'goal-contract@1', goal: 'Synthetic', core: Array.from({ length: n }, (_, i) => ({ id: `C${i + 1}`, claim: 'Synthetic' })) } });
  const goals = [{ ...goal, id: 'STOPPED-BEFORE', ...claims(1), failureHistory: ['incomplete blocked'], cls: 'needs-decompose' }, { ...goal, id: 'MUCH-TO-PROVE', ...claims(6) }, { ...goal, ...claims(1) }];
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} }));
  const launched: string[] = [], given: string[] = [];
  const ports: Partial<ConductorPorts> = {
    hosts: (_purpose, request) => request ? gatePlacement(now, { event() {} }, root, inputs)({ ...request, purpose: 'ta-launch', kind: 'fleet-batch', action: request.body === 'codex-mission' ? 'mission' : 'fleet-goal', body: request.body ?? 'child-harness' }) : [],
    resourceRoom: (host, inflight, body, bodies, checksTypes, proof) => fleetResourceRoom(host, inflight, body, now, root, inputs, { event() {} }, bodies, checksTypes, proof),
    preemptible: () => true, proofAllowed: () => true, accountPin: () => ({ account: null, why: 'synthetic' }),
    launch: (host, _batch, rows) => { launched.push(host); given.push(...rows.map(r => r.id)); return { ok: true, detail: 'synthetic launch' }; },
    // As HQ has it: a mission may be started somewhere, so a host is asked for a mission's room unless the pass says otherwise (12-23 19:06).
    ...(door ? { launchMission: () => { throw new Error('a proof runs in a child harness'); }, missionAvailable: () => ({ door: 'native' as const, why: 'synthetic' }) } : {}),
  };
  const deps = (runId: string): ConductorDeps => ({ dir, ports: ports as ConductorPorts, policy: loadFleetConductorPolicy(), now: new Date(now), runId });
  nodePlace(deps('before'));
  assert.deepEqual(launched, [], 'a spot nobody asked to prove its image takes no work');
  writeFileSync(proofRequestPath(dir), JSON.stringify({ host: asked, launchedAt: at, at, expires: new Date(now + 60_000).toISOString() }));
  nodePlace(deps('asked'));
  assert.deepEqual(launched, [asked], 'the asked spot runs the first capsule of its image');
  assert.deepEqual(given, [goal.id], 'the proof takes the untried goal with the least to prove');
}
export const simWorldScenarios: readonly SimWorldScenario[] = [...(['ready', 'withdraw', 'stale'] as const).map((edge): SimWorldScenario => ({
  id: edge === 'ready' ? 'GOAL-FLEET-COMMON-RESOURCE-CHECK-PROOF' : `FLEET-COMMON-RESOURCE-${edge.toUpperCase()}`,
  title: `Guardian common fleet placement: ${edge}`,
  async run(ctx) { resourceScene(ctx.universeRoot, edge); return { ok: true }; },
})), {
  id: 'FLEET-COMMON-RESOURCE-FIRST-PROOF',
  title: 'The real room question lets a spot without the hand role run its image\'s first capsule, and only that spot',
  async run(ctx) { for (const door of [false, true]) firstProof(join(ctx.universeRoot, String(door)), door); return { ok: true }; },
}];
