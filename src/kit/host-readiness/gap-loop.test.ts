import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../elanous-config-dir.js';
import { capabilityGaps, handoffGaps, loadGapPolicy, type CapabilityGap } from './gap-loop.js';
import { repairs } from './normalize.js';
import { failures, promoteRepeatFailures, recordHealResult } from '../failure-inbox/index.js';
import { liveWriteRows } from './live.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { healMeasurements } from './capability.js';
import { opsNumber } from '../ops-values/reader.js';
import type { HostFact } from '../resource-facts/types.js';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'heal-gap-test-')); setElanousConfigDir(root); });
afterEach(() => { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); });
const now = Date.parse('2026-12-21T12:00:00Z');
function fact(roles: HostFact['roles'], passed: string[]): HostFact {
  const readiness = { at: new Date(now).toISOString(), verdict: 'ready' as const, kind: 'relay' as const,
    passed, failed: [], reason: 'Synthetic measurement', repoLagH: 0 };
  return { host: 'synthetic-capability', roles, paid: true, paidApproved: true, preemptible: true,
    health: 'healthy', hq: false, source: 'ledger', state: 'active', priority: 0, ncpu: null, note: null,
    readiness, capability: healMeasurements(readiness, {}) };
}
test('grant boundary, alternative bundle and evidence expiry', () => {
  const p = loadGapPolicy(root);
  expect(capabilityGaps(fact([], []), now, p)).toEqual([]);
  const review = fact(['review'], ['relay_status']);
  expect(capabilityGaps(review, now, p)).toEqual([]);
  expect(capabilityGaps(review, now + 86_400_000, p)[0]?.missing).toEqual(['relay_status']);
  expect(capabilityGaps({ ...review, registryHealthAt: new Date(now + 1).toISOString() }, now + 1, p)[0]?.missing)
    .toEqual(['relay_status']);
});
test('bundle repository lag and unknown recipe remain explicit gaps', () => {
  const h = fact(['hand'], ['base', 'repo_fresh', 'work_tree', 'git_identity', 'data_disk', 'worker_identity', 'relay_status', 'eln_version', 'gate_mirror', 'pty_spawn']);
  const p = loadGapPolicy(root);
  expect(capabilityGaps(h, now, p)).toEqual([]);
  // HOTFIX 12-22: B-FLEET max_repo_lag_h is dropped while repo_fresh is unmeasurable from the install dir
  // (READINESS-REPO-FRESH-HQ-TIP restores it and this expectation) — an unknown lag must not close the fleet.
  const gaps = capabilityGaps({ ...h, readiness: { ...h.readiness!, repoLagH: Infinity } }, now, { recipes: {} });
  expect(gaps.filter(g => g.bundle === 'B-FLEET')).toEqual([]);
});
test('repeated sweeps for an unchanged open capability gap do not inflate count or promote FAIL-STRUCT', async () => {
  const p = loadGapPolicy(root);
  const fixed: HostFact = {
    ...fact(['hand'], ['base', 'repo_fresh', 'work_tree', 'git_identity', 'worker_identity', 'relay_status', 'eln_version']),
    host: 'aws9',
    preemptible: false,
    tags: ['billing:fixed', 'role:hand'],
  };
  const gaps = capabilityGaps(fixed, now, p).filter(g => g.bundle === 'B-FLEET');
  expect(gaps).toHaveLength(1);
  expect(gaps[0]?.missing).toEqual(['data_disk']);

  for (let i = 0; i < 4; i++) {
    await handoffGaps(root, 'aws9', gaps, [], now + i * 60_000);
  }
  const open = failures(root).filter(r => r.closed === undefined && r.by === 'HEAL' && r.ref === 'fleet-capacity');
  expect(open).toHaveLength(1);
  expect(open[0]?.count).toBe(1);
  const promoted: string[] = [];
  promoteRepeatFailures(root, now + 300_000, (_, cell) => { promoted.push(cell.id); });
  expect(promoted).toEqual([]);
});

test('handoffGaps deduplicates identical open capability gaps across sweeps until restored', async () => {
  const host = 'spot-aws-12211508-a420c34b';
  const gap: CapabilityGap = {
    host,
    tier: 'fixed',
    bundle: 'B-SHARD',
    grants: ['test', 'test-shard'],
    missing: ['base', 'data_disk'],
    recipes: [{ id: 'runtime', checks: ['base', 'data_disk'], eta_min: 15, next: 'HEAL diagnoses the failed runtime probe, restores it, and remeasures.' }],
    unassigned: [],
  };
  for (let i = 0; i < 5; i++) {
    await handoffGaps(root, host, [gap], [], now + i * 300_000);
  }
  const open = failures(root).filter(r => r.by === 'HEAL' && r.ref === 'fleet-capacity');
  expect(open).toHaveLength(1);
  expect(open[0]?.count).toBe(1);
  const promoted: string[] = [];
  promoteRepeatFailures(root, now + 1_200_000, (_, cell) => promoted.push(cell.id));
  expect(promoted).toEqual([]);

  const restoreAt = now + 1_500_000;
  liveWriteRows([{
    host,
    row: { verdict: 'ready', at: new Date(restoreAt).toISOString(), failed: [], passed: ['base', 'gate_mirror', 'pty_spawn', 'data_disk'] },
  }], resourceLedgerPath(root), new Date(restoreAt));
  await handoffGaps(root, host, [], ['B-SHARD'], restoreAt);
  const closed = failures(root).filter(r => r.by === 'HEAL' && r.ref === 'fleet-capacity');
  expect(closed).toHaveLength(1);
  expect(closed[0]?.status).toBe('closed');
  expect(closed[0]?.closed).toBe(restoreAt);
});

test('AF51DEEB597345AA743C: an owned single-volume host keeps test-shard; a paid fixed VM still owes a data volume', () => {
  const p = loadGapPolicy(root);
  const local = (passed: string[]): HostFact => ({ ...fact(['test-shard'], passed), paid: false, preemptible: false, tags: ['billing:owned'] });
  expect(capabilityGaps(local(['base', 'gate_mirror', 'pty_spawn', 'root_disk', 'root_scratch']), now, p)).toEqual([]);
  const fixed: HostFact = { ...fact(['test-shard'], ['base', 'gate_mirror', 'pty_spawn', 'root_disk', 'root_scratch']), preemptible: false, tags: ['billing:fixed'] };
  expect(capabilityGaps(fixed, now, p).find(g => g.bundle === 'B-SHARD')?.missing).toEqual(['data_disk']);
  expect(capabilityGaps(local(['base', 'gate_mirror', 'pty_spawn', 'root_scratch']), now, p).find(g => g.bundle === 'B-SHARD')?.missing)
    .toEqual(['data_disk']);
});

test('handoffGaps does not inflate count for an unchanged open gap', async () => {
  const p = loadGapPolicy(root);
  const h = fact(['gate'], ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn']);
  const gaps = capabilityGaps(h, now, p).filter(g => g.bundle === 'B-PREGATE');
  expect(gaps.length).toBe(1);
  await handoffGaps(root, h.host, gaps, [], now);
  await handoffGaps(root, h.host, gaps, [], now + 300_000);
  await handoffGaps(root, h.host, gaps, [], now + 600_000);
  const rows = failures(root).filter(r => r.ref === 'fleet-capacity' && r.by === 'HEAL');
  expect(rows.length).toBe(1);
  expect(rows[0]?.count).toBe(1);
  expect(rows[0]?.observationRevision).toBe(2);
  // Stale repair captured before re-observation must be rejected even though count stayed 1.
  expect(recordHealResult(root, rows[0]!.id, now + 700_000, `host ready ${h.host}/B-PREGATE measured ${new Date(now).toISOString()}`, 'stale', 1, 0)).toBe(false);
  expect(failures(root).find(r => r.id === rows[0]!.id)?.closed).toBeUndefined();
  expect(recordHealResult(root, rows[0]!.id, now + 800_000, `host ready ${h.host}/B-PREGATE measured ${new Date(now + 800_000).toISOString()}`, 'fresh', 1, rows[0]!.observationRevision ?? 0)).toBe(true);
  expect(failures(root).find(r => r.id === rows[0]!.id)?.status).toBe('closed');
});

test('local gate host satisfies B-PREGATE via root_disk without repeating data_disk gap; fixed VM still requires data_disk', () => {
  const p = loadGapPolicy(root);
  const localGate: HostFact = {
    ...fact(['gate'], ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'root_disk']),
    host: 'aws8',
    paid: false,
    paidApproved: false,
    preemptible: false,
    tags: ['role:gate', 'billing:owned'],
  };
  expect(capabilityGaps(localGate, now, p)).toEqual([]);
  const fixedGate: HostFact = {
    ...localGate,
    host: 'fixed-gate',
    paid: true,
    paidApproved: true,
    tags: ['role:gate', 'billing:fixed'],
  };
  expect(capabilityGaps(fixedGate, now, p).find(g => g.bundle === 'B-PREGATE')?.missing).toEqual(['data_disk']);
});

test('FAIL-STRUCT-8F287FD90EDE0F9EC3F5-1814: spot gate host triggers spot-kit when both data_disk and root_scratch fail, not when either passes', () => {
  const spotGate: HostFact = {
    ...fact(['gate'], ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'root_disk']),
    host: 'spot-gate-1',
    paid: true,
    paidApproved: true,
    preemptible: true,
    tags: ['role:gate', 'billing:spot'],
  };
  const sweep = (dataOk: boolean, scratchOk: boolean) => ({
    host: spotGate.host,
    kind: 'relay' as const,
    outcome: 'ready' as const,
    failed: [],
    passed: ['ssh', 'tailnet', 'base'],
    checks: [
      { id: 'data_disk' as const, ok: dataOk, value: dataOk ? 'ok' : 'unmeasured', required: false },
      { id: 'root_scratch' as const, ok: scratchOk, value: scratchOk ? 'ok' : 'unmeasured', required: false },
    ],
    why: 'ready',
    measuredAt: new Date(now).toISOString(),
  });
  expect(repairs(spotGate, sweep(false, false))).toEqual(['spot-kit']);
  expect(repairs(spotGate, sweep(false, true))).toEqual([]);
  expect(repairs(spotGate, sweep(true, false))).toEqual([]);
  expect(repairs(spotGate, { ...sweep(false, false), checks: [sweep(false, false).checks[0]!] })).toEqual(['spot-kit']);
});

test('recipe-less capability gap records occurrences and promotes one structural recovery across matching hosts', async () => {
  const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
  const gapFor = (host: string): CapabilityGap => ({
    host,
    tier: 'fixed',
    bundle: 'B-PREGATE',
    grants: ['gate'],
    missing: ['unmapped_probe'],
    recipes: [],
    unassigned: ['unmapped_probe'],
  });
  for (let i = 0; i < min; i++) {
    await handoffGaps(root, 'fixed-a', [gapFor('fixed-a')], [], now + i * 60_000);
    await handoffGaps(root, 'fixed-b', [gapFor('fixed-b')], [], now + i * 60_000);
  }
  const open = failures(root).filter(r => r.closed === undefined && r.by === 'HEAL' && r.ref === 'fleet-capacity');
  expect(open).toHaveLength(2);
  expect(open.map(r => r.count)).toEqual([min, min]);
  const promoted: string[] = [];
  promoteRepeatFailures(root, now + min * 60_000, (_, cell) => { promoted.push(cell.id); });
  expect(promoted).toHaveLength(1);
  const after = failures(root).filter(r => r.closed === undefined && r.by === 'HEAL' && r.ref === 'fleet-capacity');
  expect(after.every(r => r.structCell === promoted[0] && r.verdict === 'STRUCTURAL')).toBe(true);
});
