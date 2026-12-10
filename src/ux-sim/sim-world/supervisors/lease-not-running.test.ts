// LEASE-NOT-RUNNING-1 — record the pre-change RED, then the real handler must pass.
// Done-when: bun test src/ux-sim/sim-world/supervisors/lease-not-running.test.ts passes
// after recording the pre-change RED result.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import {
  baselineClaimWithoutLease,
  claimWithLease,
  simWorldScenarios,
  type LeaseClaimInput,
} from './lease-not-running.js';

const simDirs: string[] = [];
afterEach(() => { for (const d of simDirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const NAMED_LEASE_MS = 120_000;
const ONE_ACTIVE = 1;
const HOUR_MS = 3_600_000;

const input = (over: Partial<LeaseClaimInput> = {}): LeaseClaimInput => ({
  template: 'lease-not-running',
  area: 'sim',
  goal: 'exercise lease',
  owner: 'HAND-100',
  parent: null,
  holder: 'cli-1-lease',
  maxActive: ONE_ACTIVE,
  staleMs: HOUR_MS,
  reuse: null,
  ...over,
});

test('LEASE-NOT-RUNNING-1 records the pre-change RED: claim without leaseMs stays active forever', () => {
  const baseline = baselineClaimWithoutLease(input());
  expect(baseline.red).toBe(true);
  expect(baseline.why).toBe('createElanLedger.claim without leaseMs left an active row with no expiry');
  expect(baseline.claim.ok).toBe(true);
  if (baseline.claim.ok) {
    expect(baseline.claim.row.state).toBe('active');
    expect(baseline.claim.row.leaseMs ?? null).toBeNull();
  }
});

test('LEASE-NOT-RUNNING-1 refuses a claim that would run with no expiry', () => {
  const refused = claimWithLease(input());
  expect(refused.red).toBe(true);
  expect(refused.claim).toEqual({
    ok: false,
    refused: 'locked',
    detail: 'claim without leaseMs would stay active with no expiry',
  });
});

test('LEASE-NOT-RUNNING-1 keeps the current main result when leaseMs is already named', () => {
  const named = claimWithLease(input({ leaseMs: NAMED_LEASE_MS, holderPid: process.pid }));
  expect(named.red).toBe(false);
  expect(named.claim.ok).toBe(true);
  if (named.claim.ok) {
    expect(named.claim.row.state).toBe('active');
    expect(named.claim.row.leaseMs).toBe(NAMED_LEASE_MS);
  }
});

test('supervisors/LEASE-NOT-RUNNING sim scenario passes with lease refusal, lock hold, and expiry reclaim', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-not-running-sim-'));
  simDirs.push(root);
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    world: 'supervisors',
    scenarioId: 'LEASE-NOT-RUNNING',
    seed: 1,
    engine: 'legacy',
    universeRoot: root,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5,
    device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map(s => s.id)).toEqual(['LEASE-NOT-RUNNING']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.some(e => e.kind === 'lease-not-running')).toBe(true);
});
