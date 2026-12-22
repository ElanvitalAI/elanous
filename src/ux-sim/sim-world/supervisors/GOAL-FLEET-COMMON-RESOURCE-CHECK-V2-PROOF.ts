import { join } from 'node:path';
import assert from 'node:assert/strict';
import { fleetResourceRoom, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { missionPad } from '../../../kit/fleet-conductor/mission-pad.js';
import { nodeExecution, nodePlace } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

export function missionFact(host: string, now: number, preemptible = true): HostFact {
  const at = new Date(now).toISOString();
  const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
    // Explicit synthetic observations: do not manufacture evidence from the gate's requirements.
    passed: ['base', 'work_tree', 'eln_version', 'git_identity', 'codex', 'codex_mirror',
      'gh', 'gh_auth', 'mission_launch', 'impl_role', 'worker_identity', 'pty_spawn', 'brain_login'] };
  return { host, roles: ['hand'], paid: true, paidApproved: true, preemptible, hq: false,
    health: 'healthy', priority: 0, ncpu: 32, load1: 0, loadAt: at, memAvailGb: 60,
    diskFreeMb: 65536, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null) };
}

export function missionResourceScene(root: string, edge: 'ready' | 'withdraw' | 'stale', observeEvent = true) {
  const now = Date.now(), host = crypto.randomUUID();
  let fact = missionFact(host, now);
  const inputs = () => ({ facts: [fact], evidence: [fact], slots: null });
  const room = (body: 'codex-mission' | 'child-harness') => fleetResourceRoom(host, 0, body, now, root, inputs(), { event() {} });
  assert.equal(room('child-harness').cap, 0, 'mission-only pad must not satisfy B-FLEET');
  assert.ok(room('codex-mission').cap > 0, 'mission room must use B-MISSION and body weight');
  let launches = 0;
  // Conductor dir sits at the canonical <universe>/loop-agents/fleet-conductor so the canary ledger (dirname²) stays in the universe.
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  const c = rig(dir, 'MISSION-RESOURCE', () => true, {
    hosts: (_purpose, request) => request ? gatePlacement(now, { event() {} }, root, inputs())({ ...request,
      purpose: 'ta-launch', kind: 'fleet-batch', action: request.body === 'codex-mission' ? 'mission' : 'fleet-goal' }) : [host],
    resourceRoom: (h, n, body, bodies) => fleetResourceRoom(h, n, body, now, root, inputs(), { event() {} }, bodies),
    missionAvailable: () => missionPad(fact, false, null, now),
    launchMission: () => { launches++; return { ok: true, id: crypto.randomUUID() }; },
    readMission: () => ({ status: 'running', id: 'synthetic-receipt' }),
  });
  const d = c.d(new Date(now));
  nodeExecution(d);
  assert.equal(nodePlace(d).outcome, 'placed', 'mission-only pad must place at the real entry point');
  assert.equal(launches, 1);
  if (edge === 'ready') return;
  if (observeEvent && edge === 'withdraw') fact = { ...fact, health: 'unhealthy' };
  else if (observeEvent) fact = { ...fact, loadAt: new Date(now - 86_400_000).toISOString() };
  // A fresh goal after the synthetic host-loss/stale-capacity event must wait.
  const next = rig(dir, 'MISSION-AFTER-EVENT', () => true, d.ports).d(new Date(now));
  nodeExecution(next);
  nodePlace(next);
  assert.equal(launches, 1, 'new work must stop after the guardian event');
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['ready', 'withdraw', 'stale'] as const).map(edge => ({
  id: edge === 'ready' ? 'GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF' : `FLEET-COMMON-V2-${edge.toUpperCase()}`,
  title: `Mission bundle room: ${edge}`,
  async run(ctx) { missionResourceScene(ctx.universeRoot, edge); return { ok: true }; },
}));
