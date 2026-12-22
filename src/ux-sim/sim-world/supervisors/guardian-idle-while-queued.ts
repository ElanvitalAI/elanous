import { idlePlacementPenalty, idlePolicy, recordGuardianKpi, runIdleCapacity, type IdleInput } from '../../../kit/res-organs/idle-capacity.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

const at = new Date('2026-12-21T23:45:00Z');
export function idleFixture(): IdleInput {
  const host = (name: string, load1: number): HostFact => ({ host: name, load1, ncpu: 16, loadAt: at.toISOString(), roles: ['test'], paid: false, paidApproved: false, hq: false, health: 'healthy', registryHealth: 'ready', priority: 1, source: 'ledger', note: null });
  return { hosts: [host('synthetic-busy', 32), host('synthetic-idle', 4)], eligible: () => true, ready: () => true,
    desk: { at: at.toISOString(), lanes: [{ lane: 'test-run', eligibleHosts: ['synthetic-idle'], queued: 1600, hostRoom: 15, capRoom: 30, room: 15, running: 1.35, oldestAgeMin: 438, targetMin: 10, estMin: 1, needSlots: 1600, over: true, empty: false, held: 0, action: 'over' }], requested: [], pending: 0, budget: { limitSec: 1, usedSec: 0 } } };
}
const run = (scene: string): SimWorldScenario['run'] => async ctx => {
  const input = idleFixture(); const policy = idlePolicy(ctx.universeRoot); const mail: string[] = []; let probes = 0; let cleared = 0;
  const ports = { post: (_key: string, to: string, body: string) => { mail.push(`${to}: ${body}`); return scene === 'refused' ? null : mail.length; }, reprobe: () => { probes++; return true; }, clearReady: () => { cleared++; return true; } };
  if (scene === 'cap') input.desk!.lanes[0] = { ...input.desk!.lanes[0]!, capRoom: 3, room: 3 };
  if (scene === 'stale') input.desk = { ...input.desk!, at: new Date(at.getTime() - 11 * 60_000).toISOString() };
  if (scene === 'lost') input.hosts = input.hosts.map(h => ({ ...h, load1: null }));
  if (scene === 'health') input.hosts = input.hosts.map(h => h.host === 'synthetic-idle' ? { ...h, registryHealth: 'degraded' } : h);
  if (scene === 'balanced') { input.desk!.lanes[0] = { ...input.desk!.lanes[0]!, queued: 0 }; input.hosts = input.hosts.map(h => ({ ...h, load1: 4 })); }
  let result = runIdleCapacity(ctx.universeRoot, at, ports, input, policy);
  if (scene === 'health') {
    input.hosts = input.hosts.map(h => ({ ...h, readiness: { verdict: 'ready', at: new Date(at.getTime() + 60_000).toISOString(), failed: [] } }));
    result = runIdleCapacity(ctx.universeRoot, new Date(at.getTime() + 2 * 60_000), ports, input, policy);
  }
  if (scene === 'refused') for (const minute of [2, 4, 6]) result = runIdleCapacity(ctx.universeRoot, new Date(at.getTime() + minute * 60_000), ports, input, policy);
  recordGuardianKpi(ctx.universeRoot, at, result.ok ? 0 : 1, result.ok);
  const state = fileAgentMemory(ctx.universeRoot, 'guardian', 'OP').readState();
  const penalty = idlePlacementPenalty(ctx.universeRoot, 'synthetic-busy', at.getTime());
  const pass = scene === 'balanced' ? result.ok && mail.length === 0 && penalty === 0
    : scene === 'refused' ? mail.some(m => m.startsWith('OP: [P0] escalate')) && result.actions.length === 0
    : scene === 'stale' || scene === 'lost' ? !result.ok && result.actions.includes('restore-observation')
    : scene === 'cap' ? result.actions.includes('cap-request') && mail.some(m => m.startsWith('TC:'))
    : scene === 'health' ? probes === 1 && cleared === 1 && result.actions.includes('health-clear')
    : !result.ok && result.kpis.queued_while_room_min === 428 && result.actions.includes('dispatcher-underfill') && penalty > 0;
  ctx.recorder.event('E1:guardian-idle', { scene, kpis: result.kpis, actions: result.actions, mail, penalty, state });
  return pass && state.ticks === 1 && state.lastKpi !== null && state.kpiOk === result.ok ? { ok: true }
    : { ok: false, diff: JSON.stringify({ scene, result, mail, penalty, state }) };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-GUARDIAN-IDLE-WHILE-QUEUED-PROOF', title: 'Queued work uses ready idle capacity', run: run('queue') },
  { id: 'GUARDIAN-IDLE-CAP-BOUND', title: 'Cap-bound queue requests its ledger owner', run: run('cap') },
  { id: 'GUARDIAN-IDLE-REFUSED-TWICE', title: 'L2 refused actions escalate and stop repeating', run: run('refused') },
  { id: 'GUARDIAN-IDLE-STALE-DESK', title: 'L2 stale desk is an observation breach', run: run('stale') },
  { id: 'GUARDIAN-IDLE-LOST-HOST', title: 'L2 host telemetry loss is never green', run: run('lost') },
  { id: 'GUARDIAN-IDLE-DEGRADED-READY', title: 'Fresh readiness conflicts wake the readiness sweep', run: run('health') },
  { id: 'GUARDIAN-IDLE-BALANCED', title: 'Balanced fleet stays silent', run: run('balanced') },
];
