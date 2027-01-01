import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { fleetRoomReader } from '../../../kit/gate-desk/placement.js';
import { loadFleetConductorPolicy, nodePlace, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { bodyRoomLine, bodyRoomTable, bodyTotals, recordBodyRooms } from '../../../kit/fleet-conductor/body-room.js';
import { readWorldActors, resolveFacts } from '../../../kit/resource-facts/facts.js';
import { recordWorldEventsWith } from '../../../resource-ledger/resource-ledger.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readGraphBody, GRAPH_BODY_TICK } from '../../../loop-agent/v3/graph-body.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { seedAgent } from './fleet-audit.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export type Edge = 'shut' | 'open' | 'old' | 'unmeasured';
/** 12-22: no subagent could start anywhere (a workstation out of memory · fixed servers without a data disk) and GUARDIAN, which read
 *  room by check lane only, said nothing. `enabled` false = that GUARDIAN. */
export async function bodyRoomScene(root: string, edge: Edge, enabled = true, ledger = join(root, `${edge}-world.jsonl`)) {
  const now = new Date(), at = now.toISOString();
  const passed = ['base', 'work_tree', 'eln_version', 'git_identity', 'codex', 'codex_mirror', 'gh', 'gh_auth', 'mission_launch', 'impl_role',
    'worker_identity', 'root_disk', 'root_scratch', 'data_disk', 'repo_fresh', 'relay_status', 'brain_login', 'pty_spawn', 'unheld', 'tailnet_name'];
  const make = (host: string, over: Partial<HostFact>, without: readonly string[] = []): HostFact => {
    const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0, passed: passed.filter(id => !without.includes(id)) };
    return { host, roles: ['hand'], paid: false, paidApproved: true, hq: false, health: 'healthy', priority: 0, ncpu: 16, load1: 1, loadAt: at,
      memAvailGb: 60, diskFreeMb: 200_000, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null), ...over };
  };
  const desk = make('desk-a', { memAvailGb: 2 }), fixed = make('fixed-b', { load1: 40, paid: true, tags: ['role:hand', 'billing:on-demand'] }, ['data_disk', 'root_scratch']);
  const spot = make('spot-c', { paid: true, preemptible: true });
  const blind = make('desk-d', { loadAt: new Date(+now - 3 * 3_600_000).toISOString() });   // not-policy: unit conversion
  const hosts = edge === 'shut' ? [desk, fixed] : edge === 'unmeasured' ? [desk, blind] : [desk, fixed, spot];

  const dir = join(root, edge);
  for (const at of [dir, dirname(ledger)]) mkdirSync(at, { recursive: true });
  const goal = { id: 'SYNTHETIC-CELL', version: 'v', kind: 'implement', world: 'ops', priority: 'P0', title: 'Synthetic', done: 'Synthetic proof',
    route: 'goal', why: '', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Synthetic work' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal.id]: goal }, batches: {}, pregates: {} }));
  recordWorldEventsWith(ledger, () => hosts.map(f => ({ event: 'world-actor' as const, at, by: 'sim', actor: { id: `host:${f.host}`, kind: 'host' as const, mode: 'owner' as const, host: f.host, meta: { roles: f.roles } } })));
  let launches = 0;
  const inputs = { facts: hosts, evidence: hosts, slots: null }, silent = { event() {} };
  const batchHost = (host: string) => { const f = hosts.find(h => h.host === host)!; return { hostname: host, cpus: f.ncpu!, load1: f.load1!, freeRamMb: f.memAvailGb! * 1024, totalRamMb: null }; };
  const ports: Partial<ConductorPorts> = { hosts: () => hosts.map(f => f.host), batchHost, resourceRoom: fleetRoomReader(+now, root, inputs, silent, true),
    preemptible: host => hosts.find(f => f.host === host)?.preemptible === true, accountPin: () => ({ account: null, why: 'synthetic' }),
    launch: () => { launches++; return { ok: true, detail: 'synthetic launch' }; } };
  const deps: ConductorDeps = { dir, ports: ports as ConductorPorts, policy: loadFleetConductorPolicy(), now, runId: edge };

  if (enabled) assert.equal(recordBodyRooms(root, now, { deps, hosts, ledger }), hosts.length);
  // A reader has the world ledger and nothing else.
  const { actors } = readWorldActors(ledger, now);
  const seen = resolveFacts({ actors, policy: null, now } as Parameters<typeof resolveFacts>[0]).hosts.filter(f => hosts.some(h => h.host === f.host));
  const readAt = +now + (edge === 'old' ? 60 : 1) * 60_000;   // not-policy: unit conversion
  const totals = bodyTotals(seen, readAt, 15), subagent = totals.find(t => t.body === 'subagent')!, line = bodyRoomLine(totals);   // not-policy: scene bound

  if (edge === 'shut') {
    assert.deepEqual([subagent.n, subagent.unknown], [0, []], `no subagent seat anywhere must be a known fact: ${line}`);
    const why = subagent.blocks.map(b => b.why).join(' / ');
    assert.match(why, /below RAM floor/); assert.match(why, /missing data_disk/);
    assert.match(why, /overloaded/, 'the second reason of the fixed server is named too: opening the disk rule alone would open nothing');
    assert.match(bodyRoomTable(seen, readAt, 15), /missing data_disk/);   // not-policy: scene bound
    assert.match(line, /subagent 0 \(/);
    const auditRoot = join(root, 'audit');
    const card = readGraphBody('supervisor-auditor-agent').card;
    const members: FleetMember[] = [{ id: 'watch-worker', l0: 'TC', trigger: null, cadenceMin: 15 }];
    seedAgent(auditRoot, { id: 'watch-worker', l0: 'TC', tickAgoMin: 1, kpiOk: false, breachAgoMin: 150, lessons: 1,
      journal: [{ status: 'refused', what: 'body-room: 0', agoMin: 5 }] }, +now);
    const posted: Array<{ key: string; body: string }> = [];
    const auditDeps: FleetAuditDeps = {
      members: () => members, reading: (m, n, w) => readFleetReading(auditRoot, m, n, w),
      refire: () => ({ ok: true, line: 'queued' }), bus: () => 'posted', notify: () => true,
      bodyRoom: () => line,
      post: (key, _to, body) => { posted.push({ key, body }); return posted.length; },
    };
    const body = createFleetAuditBody({ stateRoot: auditRoot, card }, auditDeps);
    await tickAgent(card, body, { memory: fileAgentMemory(auditRoot, card.id, card.supervisor),
      post: (k, _to, b) => { posted.push({ key: k, body: b }); return posted.length; }, beat: () => {} },
      now, { graph: GRAPH_BODY_TICK, policies: card.policies });
    const summary = posted.find(m => m.key.startsWith('fleet-audit:summary:'))?.body ?? '';
    assert.ok(summary.includes(line), `hourly summary must keep body-room line:\n${summary}`);
    assert.match(summary, /\n원장: /, `hourly summary must keep ledger path even with watch-only + bodyRoom:\n${summary}`);
    assert.ok(summary.split('\n').length <= Number(card.policies?.summary_lines_max ?? 6), `hourly summary must fit summary_lines_max:\n${summary}`);
  }
  if (edge === 'open') {
    const open = seen.find(f => f.host === spot.host)!.bodyRoom!.bodies;
    assert.ok(subagent.n > 0 && subagent.n === open.subagent.n && totals.find(t => t.body === 'child-harness')!.n > 0, line);
    assert.equal(open['subagent-code'].n, 0); assert.match(open['subagent-code'].why!, /max_subagent_level/);   // no ledger row = code is closed
  }
  if (edge === 'old') assert.deepEqual([subagent.n, subagent.unknown.length], [0, hosts.length], `an old row is neither free nor full: ${line}`);
  if (edge === 'unmeasured') assert.deepEqual([subagent.n, subagent.unknown, [...new Set(subagent.blocks.flatMap(b => b.hosts))]], [0, [blind.host], [desk.host]], line);

  nodePlace(deps);
  assert.equal(launches, edge === 'open' || edge === 'old' ? 1 : 0, 'the table and the placement that follows agree');
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['shut', 'open', 'old', 'unmeasured'] as const).map(edge => ({
  id: edge === 'shut' ? 'GOAL-GUARDIAN-BODY-ROOM-TABLE-PROOF' : `GUARDIAN-BODY-ROOM-${edge.toUpperCase()}`,
  title: `Room by body on every host: ${edge}`,
  async run(ctx) { await bodyRoomScene(ctx.universeRoot, edge); return { ok: true }; },
}));
