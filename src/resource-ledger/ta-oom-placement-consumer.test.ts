// TA-OOM-PLACEMENT-CONSUMER (0.4.12 P1):
// Synthetic test-universe verification for the full OOM self-heal -> placement-requests.jsonl ->
// scheduler/RES consumer -> next-tier host assignment loop.

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selfHealAfterChildExit } from '../cli/ta-oom-self-heal.js';
import {
  consumePlacementRequests,
  readPlacementAssignments,
  readPlacementRequests,
  selectRelocationHost,
  type PlacementHostCandidate,
} from './ta-oom-placement-consumer.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    try { rmSync(tempDirs.pop()!, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('TA-OOM-PLACEMENT-CONSUMER (0.4.12 P1): consumes placement-requests.jsonl to relocate one tier up', () => {
  test('end-to-end synthetic universe: child-exit 137 & oom-evidence -> placement-requests.jsonl -> scheduler relocates to next-tier host idempotently', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ta-oom-consumer-sim-'));
    tempDirs.push(root);
    const auditDir = join(root, 'loop', 'orchestrator', 'sim-impact-audit');
    const debugDir = join(root, 'log');
    mkdirSync(auditDir, { recursive: true });
    mkdirSync(debugDir, { recursive: true });

    // 1. Producer writes synthetic SIGKILL (exitCode 137) for run-alpha and OOM evidence for pod-beta,
    //    plus a second SIGKILL for run-alpha (which self-heal marks needs-op without a 2nd placement request).
    writeFileSync(join(auditDir, 'run-alpha.log'), [
      JSON.stringify({ event: 'child-exit', at: '2026-12-01T10:00:00Z', runId: 'run-alpha', window: 'w1', exitCode: 137, signal: null }),
      JSON.stringify({ event: 'child-exit', at: '2026-12-01T10:05:00Z', runId: 'run-alpha', window: 'w2', exitCode: 137, signal: null }),
    ].join('\n') + '\n', 'utf8');
    writeFileSync(join(debugDir, 'debug-20261201.log'), [
      JSON.stringify({ ts: '2026-12-01T10:02:00Z', category: 'self-implement.pod', event: 'oom-evidence', data: { job: 'pod-beta' } }),
    ].join('\n') + '\n', 'utf8');

    const decisions = await selfHealAfterChildExit(root, debugDir);
    expect(decisions.map((d) => ({ subject: d.subject, decision: d.decision, toTier: d.toTier }))).toEqual([
      { subject: 'run-alpha', decision: 'relocate', toTier: 'medium' },
      { subject: 'pod-beta', decision: 'relocate', toTier: 'medium' },
      { subject: 'run-alpha', decision: 'needs-op', toTier: null },
    ]);

    const requests = readPlacementRequests(root);
    expect(requests).toHaveLength(2);

    // 2. Scheduler/RES host inventory: 1 small host (cannot be picked), 2 medium hosts with slot capacity, 1 large host
    const hosts: PlacementHostCandidate[] = [
      { host: 'worker-s1', tier: 'small', available: true, freeSlots: 4, memoryGb: 16 },
      { host: 'worker-m1', tier: 'medium', available: true, freeSlots: 1, memoryGb: 32 },
      { host: 'worker-m2', tier: 'medium', available: true, freeSlots: 2, memoryGb: 64 },
      { host: 'worker-l1', tier: 'large', available: true, freeSlots: 4, memoryGb: 128 },
    ];

    const dispatched: Array<{ subject: string; host: string; hostTier: string }> = [];
    const assignments = await consumePlacementRequests(root, {
      hosts,
      dispatcher: {
        assign(item) {
          dispatched.push({ subject: item.subject, host: item.host, hostTier: item.hostTier });
        },
      },
      now: () => new Date('2026-12-01T10:10:00Z'),
    });

    expect(assignments).toHaveLength(2);
    expect(assignments.every((a) => a.status === 'assigned' && a.assignedTier === 'medium')).toBe(true);
    // worker-m2 has highest freeSlots (2) and memoryGb (64), gets 1st request (slots 2->1);
    // then worker-m2 (1 slot, 64GB) still beats worker-m1 (1 slot, 32GB) for 2nd request (slots 1->0).
    expect(dispatched).toEqual([
      { subject: 'run-alpha', host: 'worker-m2', hostTier: 'medium' },
      { subject: 'pod-beta', host: 'worker-m2', hostTier: 'medium' },
    ]);

    // 3. Idempotent re-run: already-consumed requestKeys produce 0 new dispatches or ledger rows
    const secondRun = await consumePlacementRequests(root, {
      hosts,
      dispatcher: {
        assign() {
          throw new Error('must not re-dispatch already consumed placement requests');
        },
      },
    });
    expect(secondRun).toEqual([]);
    expect(readPlacementAssignments(root)).toHaveLength(2);
  });

  test('fails closed to needs-op when no host is available at requested next-up tier, and supports explicit higher-tier fallback', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ta-oom-consumer-noop-'));
    tempDirs.push(root);
    const ledgerDir = join(root, 'resource-ledger');
    mkdirSync(ledgerDir, { recursive: true });
    writeFileSync(join(ledgerDir, 'placement-requests.jsonl'), [
      JSON.stringify({
        event: 'placement-request',
        at: '2026-12-01T11:00:00Z',
        subject: 'pod-gamma',
        cause: 'oom',
        fromTier: 'small',
        toTier: 'medium',
      }),
    ].join('\n') + '\n', 'utf8');

    const onlySmallAndLarge: PlacementHostCandidate[] = [
      { host: 'worker-s1', tier: 'small', available: true, freeSlots: 4, memoryGb: 16 },
      { host: 'worker-m1', tier: 'medium', available: false, freeSlots: 0, memoryGb: 32 },
      { host: 'worker-l1', tier: 'large', available: true, freeSlots: 2, memoryGb: 128 },
    ];

    // Strict mode (default): never downgrades to small and refuses when medium is unavailable -> needs-op
    expect(selectRelocationHost({ fromTier: 'small', toTier: 'medium' }, onlySmallAndLarge).host).toBeNull();
    // Explicit higher-tier fallback: picks large (never small)
    expect(
      selectRelocationHost({ fromTier: 'small', toTier: 'medium' }, onlySmallAndLarge, { allowHigherTierFallback: true }).host?.host,
    ).toBe('worker-l1');

    const dispatched: string[] = [];
    const results = await consumePlacementRequests(root, {
      hosts: onlySmallAndLarge,
      dispatcher: {
        assign(item) {
          dispatched.push(item.host);
        },
      },
    });
    expect(dispatched).toEqual([]);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      event: 'placement-needs-op',
      subject: 'pod-gamma',
      assignedHost: null,
      status: 'needs-op',
    });
  });
});
