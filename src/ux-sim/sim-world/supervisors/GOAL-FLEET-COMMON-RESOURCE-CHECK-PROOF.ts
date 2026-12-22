import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { fleetResourceRoom, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { loadFleetConductorPolicy, hostBatchRoom, nodePlace, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionPad } from '../../../kit/fleet-conductor/mission-pad.js';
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
    hq: false, health: 'healthy', priority: 0, ncpu: 16, load1: 0, loadAt: at, memAvailGb: 30,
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
export const simWorldScenarios: readonly SimWorldScenario[] = (['ready', 'withdraw', 'stale'] as const).map(edge => ({
  id: edge === 'ready' ? 'GOAL-FLEET-COMMON-RESOURCE-CHECK-PROOF' : `FLEET-COMMON-RESOURCE-${edge.toUpperCase()}`,
  title: `Guardian common fleet placement: ${edge}`,
  async run(ctx) { resourceScene(ctx.universeRoot, edge); return { ok: true }; },
}));
