// POST-LAND-CORE-50542: a record whose evidence only names the instance stays open (never auto-closed on a QUICK pendingProof,
// never given an owner decision that hides the missing detail), and a user-defined goalId reaches the goal facts.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goalFactReader } from '../fleet-conductor/goal-facts.js';
import { NO_DETAIL } from './detail.js';
import { failures, submitFailure, sweepFailures } from './index.js';

const NOW = Date.parse('2026-12-24T00:00:00Z');
const BARE = '{"state":"failed","host":null,"cell":null}';
const withRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'post-land-core-'));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

test('QUICK remedy pendingProof does not auto-close a no-detail open record', async () => {
  await withRoot(async root => {
    const id = (await submitFailure('Body capsule: failed', { kind: 'loop', ref: 'batch:fc-x', by: 'RUN-DOCTOR', evidence: BARE }, root, NOW)).id;
    await sweepFailures(root, NOW + 1000, { brain: async () => 'P1 quick-win QUICK', act: async () => 'test green: remedy applied', register() {} });
    const row = failures(root).find(r => r.id === id)!;
    expect(row.closed).toBeUndefined();
    expect(row.status).not.toBe('closed');
    expect(row.pendingProof).toBeUndefined();
    expect(row.decision).toBe(NO_DETAIL);
  });
}, 30_000);

test('handoff and HEAL owner doors keep the no-detail reason on an open record', async () => {
  await withRoot(async root => {
    const handoff = await submitFailure('Supply refill stalled', { kind: 'loop', ref: 'supply-refill', by: 'BRD', handoff: 'cell-supply', evidence: BARE }, root, NOW);
    expect(handoff.closed).toBeUndefined();
    expect(handoff.decision).toBe(NO_DETAIL);
    const heal = await submitFailure('Host transport failure', { kind: 'host', ref: 'fleet-capacity', evidence: BARE }, root, NOW + 1);
    expect(heal.closed).toBeUndefined();
    expect(heal.decision).toBe(NO_DETAIL);
  });
});

test('a no-detail loop record stays open and routed after a sweep', async () => {
  await withRoot(async root => {
    const id = (await submitFailure('Body hand-tab: failed', { kind: 'loop', ref: 'worker:w1', by: 'RUN-DOCTOR', evidence: BARE }, root, NOW)).id;
    await sweepFailures(root, NOW + 1000, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
    const row = failures(root).find(r => r.id === id)!;
    expect(row).toMatchObject({ status: 'routed', decision: NO_DETAIL });
    expect(row.closed).toBeUndefined();
    expect(row.cell).toBeUndefined();
  });
});

test('goal facts resolve a user-defined goalId to its failure record (detail · closed)', () => {
  const rows = new Map<string, { status: 'closed' | 'routed'; line: string; evidence?: string; proof?: string }>([
    ['MY-GOAL', { status: 'routed', line: 'Body capsule: failed', evidence: BARE }],
    ['MY-DONE', { status: 'closed', line: 'x', evidence: 'boom', proof: 'PR merged #1' }],
  ]);
  const reader = goalFactReader({ failureFacts: () => rows as never });
  expect(reader.detail('MY-GOAL')).toBe(false);
  expect(reader.closed('MY-GOAL')).toBeNull();
  expect(reader.closed('MY-DONE')).toBe('Failure record closed: PR merged #1');
  expect(reader.detail('UNKNOWN')).toBe(true);
});
