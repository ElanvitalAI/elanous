import { gatePlacement, placementPolicy } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export function exerciseReadingClock() {
  const now = Date.now();
  const maxAge = placementPolicy().policy.maxFactAgeMin * 60_000;
  const at = new Date(now).toISOString();
  const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
    passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'data_disk', 'repo_fresh', 'relay_status', 'pty_spawn'] };
  const fact = (host: string, loadAt: string, load1 = 0) => ({ host, roles: ['hand'], paid: false, paidApproved: false,
    hq: false, health: 'healthy', priority: 0, ncpu: 32, loadAt, load1, memAvailGb: 256,
    diskFreeMb: 65536, note: null, source: 'ledger', readiness, capability: healMeasurements(readiness, null) });
  const facts = [fact('future', new Date(now + maxAge * 2).toISOString()), fact('fresh', at),
    fact('stale', new Date(now - maxAge - 10_000).toISOString()), fact('missing', ''), fact('busy', at, 64)];
  const rows: Record<string, unknown>[] = [];
  const place = gatePlacement(now, { event(row) { rows.push(row); } }, undefined, { slots: null, facts: facts as never });
  const request = { purpose: 'ta-launch' as const, kind: 'fleet-batch', action: 'fleet-goal' as const, candidates: facts.map(f => ({ host: f.host })) };
  const first = place(request), second = place(request);
  return { first, second, skipped: rows[0]?.skipped as Record<string, string> };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-50103-PROOF', title: 'Load facts are aged from the reading clock',
  async run(ctx) {
    const result = exerciseReadingClock();
    ctx.recorder.event('placement', result);
    const { first, second, skipped } = result;
    if (!first.includes('future') || !first.includes('fresh') || first.includes('stale') || first.includes('missing') || first.includes('busy') ||
        JSON.stringify(first) !== JSON.stringify(second) || skipped?.stale !== 'stale or missing facts' || skipped?.missing !== 'stale or missing facts' || skipped?.busy !== 'overloaded') return simWorldFailure(JSON.stringify(result));
    return { ok: true };
  },
}];
