import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyFakeVmState, fakeVmCloud } from './vm-lease-fake.js';
import { extendVmLease, loadVmPolicy, requestVm, tickVmLeases, vmLeasesPath } from './vm-lease.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/vm-lease-extend-door-rest-clamp-reason.js';

test('clamped extension rolls back expiry and history when the receipt write fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-clamp-rollback-'));
  try {
    const policy = loadVmPolicy();
    const cloud = fakeVmCloud(emptyFakeVmState());
    const now = new Date('2099-01-01T00:00:00.000Z');
    const secrets = new Map<string, string>();
    const requested = requestVm(root, policy, {
      provider: 'azure', os: 'windows11', regular: true,
      ttlMin: 60, // 출처: clamp-reason scene initial TTL
      budgetUsd: 0.84, // source: #56347 clamp-reason scene budget ($0.42/h for two hours)
      reason: 'test', requester: 'OP', subscription: cloud.subscription(),
    }, now);
    if (!requested.ok) throw new Error(requested.message);
    tickVmLeases(root, { cloud, policy, now: () => now, secrets: { set: (k, v) => { secrets.set(k, v); }, get: k => secrets.get(k), delete: k => { secrets.delete(k); } } });
    const before = readFileSync(vmLeasesPath(root), 'utf8');
    unlinkSync(join(root, 'receipts.jsonl'));
    mkdirSync(join(root, 'receipts.jsonl'));
    expect(() => extendVmLease(root, policy, requested.lease.id, '2099-01-01T05:00:00.000Z', now, { clamp: true, reason: 'test' })).toThrow();
    expect(readFileSync(vmLeasesPath(root), 'utf8')).toBe(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('main clamp and reason simulation preserves the guardian and receipt contract', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-clamp-main-scene-'));
  try {
    const events: unknown[] = [];
    const result = await simWorldScenarios[1]!.run({ universeRoot: root, recorder: { event: (...args: unknown[]) => { events.push(args); } } } as any);
    expect(result).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('clamp and reason simulation enters the actual lease and CLI doors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-clamp-scene-'));
  try {
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: (...args: unknown[]) => { events.push(args); } } } as any);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([['vm-lease-extend-clamp-reason', {
      budgetClampedTo: '2099-01-01T02:00:00.000Z',
      ttlClampedTo: '2099-01-02T00:00:01.000Z',
      guardianClampedTo: '2099-01-01T02:00:00.000Z',
      guardianTtlClampedTo: '2099-01-02T00:00:03.000Z',
    }]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
