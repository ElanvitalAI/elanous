import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../elanous-config-dir.js';
import { capabilityGaps, loadGapPolicy } from './gap-loop.js';
import { healMeasurements } from './capability.js';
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
  const h = fact(['hand'], ['base', 'repo_fresh', 'work_tree', 'git_identity', 'data_disk', 'worker_identity', 'relay_status', 'eln_version']);
  const p = loadGapPolicy(root);
  expect(capabilityGaps(h, now, p)).toEqual([]);
  // HOTFIX 12-22: B-FLEET max_repo_lag_h is dropped while repo_fresh is unmeasurable from the install dir
  // (READINESS-REPO-FRESH-HQ-TIP restores it and this expectation) — an unknown lag must not close the fleet.
  const gaps = capabilityGaps({ ...h, readiness: { ...h.readiness!, repoLagH: Infinity } }, now, { recipes: {} });
  expect(gaps.filter(g => g.bundle === 'B-FLEET')).toEqual([]);
});
