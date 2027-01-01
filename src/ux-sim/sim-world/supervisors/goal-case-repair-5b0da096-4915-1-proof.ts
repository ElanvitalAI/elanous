import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { verdictHolds } from '../../../kit/gate-desk/verdict-wait.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function exercisePlacementHold(root: string, unavailable = false) {
  const now = Date.now(), at = new Date(now).toISOString();
  const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
    passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'data_disk', 'repo_fresh', 'relay_status', 'pty_spawn'] };
  const fact = (host: string, loadAt: string, load1: number) => ({ host, roles: ['gate', 'hand'], paid: false, paidApproved: false,
    hq: false, health: 'healthy', priority: 0, ncpu: 32, loadAt, load1, memAvailGb: 256,
    diskFreeMb: 65536, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null) });
  const facts = [{ ...fact('stale-host', '', 0), roles: [] }, fact('busy-host', at, 100)];
  const store = fileDeskStore(root, () => now);
  const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
  submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '12', head: 'a'.repeat(40), merged: 'true' } }, now - 1200000);
  const inputs = { slots: null, get facts() { if (unavailable) throw new Error('snapshot read failed'); return facts as never; } };
  const place = gatePlacement(now, { event() { throw new Error('event disk unavailable'); } }, root, inputs);
  const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 7,
    room: () => facts.map(f => ({ host: f.host, free: 4, tags: [] })), registryHosts: () => new Set(facts.map(f => f.host)), place });
  return { report, holds: verdictHolds(store.open(), report, []) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-5B0DA096-4915-1-PROOF', title: 'Placement holds explain rejected hosts',
  async run(ctx) {
    const result = exercisePlacementHold(ctx.universeRoot);
    ctx.recorder.event('placement-hold', result);
    const hold = result.holds?.[0];
    if (hold?.code !== 'placement rejected candidates' || !hold.why.includes('stale-host: tag-mismatch') || !hold.why.includes('busy-host: not-ready'))
      return simWorldFailure(`missing host rejection evidence: ${JSON.stringify(result)}`);
    const unavailable = exercisePlacementHold(resolve(ctx.universeRoot, 'unavailable'), true);
    ctx.recorder.event('snapshot-unavailable', unavailable);
    if (unavailable.holds?.[0]?.code !== 'placement rejected candidates' || !unavailable.holds[0].why.includes('placement snapshot unavailable'))
      return simWorldFailure(`missing snapshot failure evidence: ${JSON.stringify(unavailable)}`);
    return { ok: true };
  },
}];
