import { liveWriteRows, sweepReadiness, type SshResult } from '../../../kit/host-readiness/live.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { ReadinessRow } from '../../../kit/host-readiness/index.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function proveGapLoop(root: string) {
  let now = new Date('2026-12-21T12:00:00Z');
  const host: HostFact = { host: 'synthetic-worker', roles: ['gate'], tags: ['role:gate', 'billing:fixed'],
    paid: true, paidApproved: true, preemptible: false, hq: false, health: 'healthy', priority: 0,
    ncpu: null, note: null, source: 'ledger', state: 'active' };
  let repaired = false;
  let diskReady = false;
  const calls: string[] = [];
  const ledger = resourceLedgerPath(root);
  const written: string[] = [];
  const probe = (): SshResult => ({ status: 0, stderr: '', startMs: now.getTime(), endMs: now.getTime(),
    stdout: Object.entries({ os: 'Linux', arch: 'aarch64', bun: '1.3.4', node: 'v25.8.2', git: 'git version 2.43.0',
      tailnet: 'ok', repo: '/synthetic/work', modules: '/synthetic/work', native: 'ok',
      disk_free_kb: '209715200', root_free_kb: '209715200', mem_total_kb: '33554432', epoch: String(now.getTime() / 1000),
      gate_runtime: repaired ? 'ok' : 'missing', gate_mirror: 'ok',
      gate_mirror_main: '0123456789abcdef0123456789abcdef01234567',
      gate_mirror_main_epoch: '1797854390', gate_mirror_now: '1797854400', pty_spawn: 'ok',
      data_disk: diskReady ? 'ok' : 'missing', brain_auth: 'ok', work_tree: 'true', git_name: 'Synthetic', git_email: 'synthetic@example.invalid',
    }).map(([k, v]) => `${k}=${v}`).join('\n') });
  const deps = { hosts: [host], policy: loadReadinessPolicy(), done: null, now: () => now,
    role: { hqVersion: null, maxPatchLag: 0, mirrorMaxMainAgeS: 60 },
    inboxRoot: root, ssh: async () => probe(),
    apply: async (action: string) => { calls.push(action); repaired = true; return true; },
    writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => {
      written.push(...rows.map(r => r.host)); return liveWriteRows(rows, ledger, now);
    } };
  const first = await sweepReadiness(deps);
  const gap = first.results[0]?.capabilityGaps;
  const pending = failures(root).filter(row => row.by === 'HEAL' && row.ref === 'fleet-capacity');
  diskReady = true;
  // The closure requires a measurement strictly newer than the recorded gap (#64732).
  now = new Date('2026-12-21T12:00:01Z');
  const second = await sweepReadiness(deps);
  const ok = calls.includes('fixed-kit') && written.length === 2
    && gap?.before.some(g => g.bundle === 'B-PREGATE' && g.missing.includes('gate_runtime'))
    && gap.after.length === 1 && gap.after[0]?.missing.join(',') === 'data_disk'
    && gap.after[0]?.recipes.some(r => r.id === 'runtime' && r.eta_min > 0)
    && pending.length === 1 && pending[0]?.evidence?.includes('data_disk')
    && second.results[0]?.capabilityGaps?.after.length === 0
    && failures(root).every(row => row.status === 'closed' && row.owner === 'HEAL')
    && foldWorld(readResourceLedger(ledger), now).actors.some(a => a.host === host.host
      && (a.meta.capability as Record<string, { ok: boolean }>).data_disk?.ok === true);
  return { ok: !!ok, calls, first, second, pending };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HEAL-GAP-LOOP-PROOF',
  title: 'Proactive granted capability gaps restore through the readiness sweep and hand off with recipe ETAs',
  async run(ctx) {
    const observed = await proveGapLoop(ctx.universeRoot);
    ctx.recorder.event('heal-gap-loop', observed);
    return observed.ok ? { ok: true } : simWorldFailure('Expected kit repair, measured residual disk gap with ETA, HEAL handoff, then convergence');
  },
}];
