import { writeFileSync } from 'node:fs';
import { isLedgerHostReachable } from '../../../commitment/pregate-receipt-dir.js';
import { join } from 'node:path';
import { hostLedgerSanity } from '../../../guardian/host-sanity.js';
import { liveReadinessGate, loadReadinessPolicy, readinessBlocks } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepHostSync } from '../../../kit/host-readiness/live.js';
import { spotOnboardBlock } from '../../../kit/onboard-done/index.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { readHostReadiness } from '../../../resource-ledger/host-readiness.js';
import { readResourceLedger, recordWorldEvents, recordHostReadinessHeartbeat } from '../../../resource-ledger/resource-ledger.js';
import { resourceUtilizationView } from '../../../resource-ledger/resource-utilization.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READINESS-SOURCES-UNIFY', title: 'One owner measurement survives stale VM, heartbeat and TSV disagreements',
  async run(ctx) {
    const host = `worker-${ctx.seed}-${ctx.engine}`;
    const ledgerPath = join(ctx.universeRoot, host + '.jsonl');
    const now = new Date();
    const at = now.toISOString();
    const old = new Date(0).toISOString();
    const row = { at, verdict: 'ready' as const, failed: [], passed: ['base', 'gate_runtime', 'root_disk', 'data_disk', 'tailnet_name', 'unheld', 'gate_role', 'gate_mirror', 'pty_spawn', 'impl_role', 'worker_identity'], probeHealthRevision: 1 };
    const stale = { ...row, at: old, verdict: 'not-ready' as const, failed: ['ssh'] };
    const kinds = ['host', 'vm'] as const;
    recordWorldEvents(kinds.map(kind => ({ event: 'world-actor' as const, by: 'loop:guardian/readiness', at,
      actor: { id: kind + ':' + host, host, kind, mode: 'owner' as const, meta: { roles: ['gate', 'test'],
        preemptible: true, registryHealth: 'ready', registryHealthAt: at, registryHealthRevision: 1,
        load1: 0, ncpu: 4, factsAt: at, ...(kind === 'vm' ? { readiness: stale } : {}) } } })), ledgerPath);
    const written = liveWriteRows([{ host, row }], ledgerPath, now);
    const late = liveWriteRows([{ host, row: stale }], ledgerPath, now);
    recordHostReadinessHeartbeat({ host, at, sshAvailable: false, maintenance: false, gateProtected: false, tools: {} }, ledgerPath);
    const facts = resourceFacts({ ledgerPath, policyFile: join(ctx.universeRoot, 'missing.json'), fresh: true });
    const f = facts.hosts.find(h => h.host === host)!;
    const events = readResourceLedger(ledgerPath);
    const warnings: string[] = [];
    const legacy = ledgerPath + '.tsv';
    writeFileSync(legacy, `host\titem\tstatus\trepaired\tat\tdetail\n${host}\tverdict\tBLOCKED\tno\t${at}\tspace\n`);
    const read = () => readHostReadiness(ledgerPath, legacy, m => warnings.push(m));
    const rows = read(); read();
    const policy = loadReadinessPolicy();
    const { contract } = liveReadinessGate();
    const spot = { ...f, roles: ['test', 'hand'] as typeof f.roles, tags: ['role:test-shard', 'role:hand'] };
    const measure = (node: string) => {
      const lines = { node, tailnet: 'ok', bun: '1', git: 'git', repo: '/r', native: 'ok', modules: '/r', epoch: '1',
        root_free_kb: '209715200', data_disk: 'ok', remote_peer: 'ok', tailnet_name: 'ok', gate_mirror: 'ok', pty_spawn: 'ok', disk_free_kb: '209715200', mem_total_kb: '33554432', work_tree: 'true', git_name: 'w', git_email: 'w@x', gh: 'missing', codex: 'ok', eln_version: '1.0.0' };
      const r = sweepHostSync({ policy, done: null, now: () => now, role: { hqVersion: '1.0.0', maxPatchLag: 0 } }, spot,
        () => ({ status: 0, startMs: 1000, endMs: 1000, stderr: '', stdout: Object.entries(lines).map(([k,v]) => k+'='+v).join('\n') }));
      if (r.outcome === 'unreachable') throw Error(r.why);
      const fact = { ...spot, readiness: { ...row, verdict: r.outcome, passed: r.passed, failed: r.failed } };
      const gap = hostLedgerSanity({ registry: [fact], disks: new Map(), policy: { roles: policy.roleChecks!, interval_min: 1, disk_passes: 2, pane_timeout_ms: 1, max_age_min: 1 } })
        .find(g => g.kind === 'readiness-gap');
      return { gap, onboard: spotOnboardBlock(fact), blocked: (lane: string) => readinessBlocks(fact, lane, policy, null, contract) };
    };
    const mixed = measure('v26.0.0'), broken = measure('');
    const checks = {
      hand: mixed.blocked('hand-placement')?.includes('gh'),
      shard: mixed.onboard === null && mixed.blocked('test-run') === null && mixed.gap?.detail === 'gh' && !mixed.gap.action,
      all: broken.blocked('test-run') && broken.blocked('hand-placement') && broken.gap?.action === 'degrade',
      owner: written === 1 && late === 0 && rows.length === 1 && rows[0]?.verdict === 'READY' && rows[0].at === at,
      duplicate: facts.warnings.some(w => w.includes('ignored readiness on vm:' + host)),
      legacy: warnings.length === 1,
      utilization: resourceUtilizationView({ hosts: [], events, now }).hosts[0]?.readiness === 'READY',
      receipt: isLedgerHostReachable(host, ledgerPath, now),
      onboard: spotOnboardBlock(f) === null,
      missing: spotOnboardBlock({ ...f, roles: ['hand'] })?.includes('git_identity'),
      base: !!spotOnboardBlock({ ...f, readiness: { ...stale, at } }),
    };
    ctx.recorder.event('readiness.sources', { checks, warnings, rows });
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure(JSON.stringify(checks), 'readiness sources');
  },
}];
