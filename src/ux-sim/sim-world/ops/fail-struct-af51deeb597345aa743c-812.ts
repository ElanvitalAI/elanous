// FAIL-STRUCT-AF51DEEB597345AA743C-812 — Owned single-volume host keeps its granted test-shard; HEAL stops refiling the data_disk gap
// 12-22: aws10 (tier local, grant test-shard) failed only data_disk and HEAL refiled «Capability gap aws10/B-SHARD» 42 times. Kind
// `host` never requires a data volume, but the root-volume substitution was spot-only, so no repair could ever restore the grant.
// The scene replays it on a synthetic owned host (same tier, grant and measurement) and drives the real capability view, gap loop and failure inbox in ctx.universeRoot and checks literals.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { capabilityView, healMeasurements } from '../../../kit/host-readiness/capability.js';
import { loadReadinessContract, readinessContractPath } from '../../../kit/host-readiness/contract.js';
import { capabilityGaps, handoffGaps, loadGapPolicy, type CapabilityGap } from '../../../kit/host-readiness/gap-loop.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SshResult } from '../../../kit/host-readiness/live.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LINE = 'Capability gap synthetic-owned/B-SHARD: restore granted abilities and remeasure.';
// One roomy root volume: work and temp on /, root above the floor, every other B-SHARD ability measured.
const SINGLE_VOLUME = ['base', 'gate_mirror', 'pty_spawn', 'root_disk', 'root_scratch'];

function fact(host: string, tier: 'owned' | 'fixed', passed: string[], now: number): HostFact {
  const readiness = { at: new Date(now).toISOString(), verdict: 'ready' as const, kind: 'relay' as const,
    passed, failed: [], reason: 'Synthetic measurement', repoLagH: 0 };
  return { host, roles: ['test-shard'], paid: tier === 'fixed', paidApproved: tier === 'fixed', preemptible: false,
    tags: ['billing:' + tier, 'role:test-shard'], health: 'healthy', hq: false, source: 'ledger', state: 'active',
    priority: 0, ncpu: null, note: null, readiness, capability: healMeasurements(readiness, {}) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-AF51DEEB597345AA743C-812',
    title: 'Owned single-volume host keeps its granted test-shard; HEAL stops refiling the data_disk gap',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = Date.parse('2026-12-22T09:00:00Z');
      const problems: string[] = [];
      const check = (ok: boolean, line: string) => { if (!ok) problems.push(line); };
      const policy = loadGapPolicy(root);
      const owned = fact('synthetic-owned', 'owned', SINGLE_VOLUME, now);

      // U1: inject the repeated failure exactly as the cell evidence recorded it (grant test-shard, missing data_disk).
      const injected: CapabilityGap = { host: 'synthetic-owned', tier: 'local', bundle: 'B-SHARD', grants: ['test-shard'], missing: ['data_disk'],
        recipes: [{ id: 'runtime', checks: ['data_disk'], eta_min: 15, next: 'HEAL diagnoses the failed runtime probe, restores it, and remeasures.' }],
        unassigned: [] };
      await handoffGaps(root, 'synthetic-owned', [injected], [], now - 60_000);
      check(failures(root).some(r => r.line === LINE && r.closed === undefined), 'injected failure row is not open');

      // C1: the real readiness sweep remeasures the host (fake SSH probe, ledger in universeRoot) and HEAL closes the gap.
      const dataDisk = 'missing';
      const host: HostFact = { ...owned, readiness: undefined, capability: undefined };
      const probe = (): SshResult => ({ status: 0, stderr: '', startMs: now, endMs: now,
        stdout: Object.entries({ os: 'Linux', arch: 'x86_64', bun: '1.3.4', node: 'v25.8.2', git: 'git version 2.43.0',
          tailnet: 'ok', repo: '/synthetic/work', modules: '/synthetic/work', native: 'ok', epoch: String(now / 1000),
          root_free_kb: '209715200', disk_free_kb: '209715200', mem_total_kb: '33554432', root_scratch: 'ok', data_disk: dataDisk,
          gate_runtime: 'ok', gate_mirror: 'ok', pty_spawn: 'ok', work_tree: 'true', git_name: 'Synthetic', git_email: 'synthetic@example.invalid',
        }).map(([k, v]) => `${k}=${v}`).join('\n') });
      const ledger = resourceLedgerPath(root);
      const deps = { hosts: [host], policy: loadReadinessPolicy(), done: null, now: () => new Date(now), inboxRoot: root,
        ssh: async () => probe(), writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => liveWriteRows(rows, ledger, new Date(now)) };
      const sweep = await sweepReadiness(deps);
      const gaps = sweep.results[0]?.capabilityGaps;
      const measured = foldWorld(readResourceLedger(ledger), new Date(now)).actors.find(a => a.host === 'synthetic-owned');
      const cap = (measured?.meta.capability ?? {}) as Record<string, { ok: boolean }>;
      ctx.recorder.event('owned.sweep', { gaps, dataDisk: cap.data_disk?.ok, rootScratch: cap.root_scratch?.ok });
      check(cap.data_disk?.ok === false && cap.root_scratch?.ok === true && cap.root_disk?.ok === true,
        `measurement is not single-volume: ${JSON.stringify(cap)} · ledger writes ${sweep.written} ${sweep.writeFailed.join(',')}`);
      check(gaps?.after.length === 0, `gaps remain after sweep: ${JSON.stringify(gaps?.after)}`);
      const view = capabilityView(owned, now);
      ctx.recorder.event('owned.view', { tier: view.tier, bundles: view.bundles, roles: view.roles });
      check(view.tier === 'local', `tier ${view.tier} !== local`);
      check(view.bundles.includes('B-SHARD'), `B-SHARD not satisfied: ${view.bundles.join(',')}`);
      check(view.roles.includes('test-shard'), `test-shard not available: ${view.roles.join(',')}`);
      const row = failures(root).find(r => r.line === LINE);
      check(row?.closed !== undefined, `remeasured host did not close the capability gap (${row?.status})`);
      // The next sweep must not reopen it (the x42 recurrence).
      await sweepReadiness(deps);
      check(failures(root).filter(r => r.line === LINE && r.closed === undefined).length === 0, 'next sweep reopened the gap');

      // Boundaries: a paid fixed VM still owes a data volume; an owned host whose root is below the floor is not admitted.
      const fixed = capabilityGaps(fact('fixed-1', 'fixed', SINGLE_VOLUME, now), now, policy).find(g => g.bundle === 'B-SHARD');
      check(JSON.stringify(fixed?.missing) === '["data_disk"]', `fixed VM gap ${JSON.stringify(fixed?.missing)}`);
      check(fixed?.recipes[0]?.id === 'runtime', 'fixed VM gap lost its runtime recipe');
      const small = capabilityGaps(fact('owned-small', 'owned', ['base', 'gate_mirror', 'pty_spawn', 'root_scratch'], now), now, policy)
        .find(g => g.bundle === 'B-SHARD');
      check(JSON.stringify(small?.missing) === '["data_disk"]', `small-root owned host gap ${JSON.stringify(small?.missing)}`);

      // E1: with the root-volume substitution removed the same host is RED again (the scene would catch a regression).
      const raw = parse(readFileSync(readinessContractPath(), 'utf8'));
      delete raw.spot_substitutions;
      const strictPath = join(root, 'no-substitution.yaml');
      writeFileSync(strictPath, stringify(raw));
      const strict = capabilityView(owned, now, loadReadinessContract(strictPath));
      check(!strict.bundles.includes('B-SHARD'), 'without the substitution B-SHARD stayed green');
      check(!strict.roles.includes('test-shard'), 'without the substitution test-shard stayed available');

      ctx.recorder.event('simkit.metric', { tasks: 1, completed: problems.length ? 0 : 1 });
      if (problems.length) return simWorldFailure(problems[0]!, problems.join(' · '));
      return { ok: true };
    },
  },
];
