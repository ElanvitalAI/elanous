import { describe, expect, test } from 'bun:test';
import type { CloudState, LeaseLike } from '../res-organs/index.js';
import {
  runGuardianVmStopTick,
  type GuardianOrganActionRecord,
  type GuardianOrganReceipt,
} from './guardian-vm-stop.js';

const NOW_MS = Date.UTC(2026, 11, 8, 8, 0, 0);

function drainingLease(id: string, host: string, startedMinAgo = 35): LeaseLike {
  const startedAt = new Date(NOW_MS - startedMinAgo * 60_000).toISOString();
  return {
    id,
    host,
    state: 'draining',
    requester: 'GATE-DESK',
    requestedAt: startedAt,
    startedAt,
    ttlMin: 60,
    note: 'stop exit 3',
  };
}

describe('GUARDIAN-ORGANS-FOUR-1: runGuardianVmStopTick', () => {
  test('draining lease with running cloud VM stops VM and closes lease in one tick with separate outcomes', () => {
    const actions: GuardianOrganActionRecord[] = [];
    const receipts: GuardianOrganReceipt[] = [];
    const stopped: string[] = [];
    const closed: string[] = [];

    const result = runGuardianVmStopTick(
      {
        leases: [drainingLease('L-1', 'cloud-vm-a')],
        cloud: new Map<string, CloudState>([['cloud-vm-a', 'running']]),
        nowMs: NOW_MS,
        drainStaleMin: 30,
      },
      {
        stopVm: (host) => {
          stopped.push(host);
          return { ok: true, cloudAfter: 'stopped', line: `stopped ${host}` };
        },
        closeLease: (lease) => {
          closed.push(lease.id);
          return { ok: true, line: `closed ${lease.id}` };
        },
        recordAction: (entry) => { actions.push(entry); },
        recordReceipt: (entry) => { receipts.push(entry); },
      },
    );

    expect(stopped).toEqual(['cloud-vm-a']);
    expect(closed).toEqual(['L-1']);
    expect(result.stoppedHosts).toEqual(['cloud-vm-a']);
    expect(result.closedLeases).toEqual(['L-1']);
    expect(result.failures).toEqual([]);
    expect(result.outcomes.map((o) => [o.action, o.leaseId, o.ok, o.actionRecorded, o.receiptRecorded])).toEqual([
      ['vm-stop', 'L-1', true, true, true],
      ['lease-close', 'L-1', true, true, true],
    ]);
    expect(actions.map((a) => `${a.action}:${a.target}`)).toEqual(['vm-stop:cloud-vm-a', 'lease-close:L-1']);
    expect(receipts.map((r) => `${r.action}:${r.target}`)).toEqual(['vm-stop:cloud-vm-a', 'lease-close:L-1']);
  });

  test('simultaneous draining-running and draining-stopped leases preserve separate outcomes and isolate stop failure', () => {
    const actions: GuardianOrganActionRecord[] = [];
    const receipts: GuardianOrganReceipt[] = [];

    const result = runGuardianVmStopTick(
      {
        leases: [
          drainingLease('L-fail', 'cloud-vm-fail'),
          drainingLease('L-stopped', 'cloud-vm-stopped'),
        ],
        cloud: new Map<string, CloudState>([
          ['cloud-vm-fail', 'running'],
          ['cloud-vm-stopped', 'stopped'],
        ]),
        nowMs: NOW_MS,
        drainStaleMin: 30,
      },
      {
        stopVm: (host) => ({ ok: false, line: `${host} stop failed` }),
        closeLease: (lease) => ({ ok: true, line: `closed ${lease.id}` }),
        recordAction: (entry) => { actions.push(entry); },
        recordReceipt: (entry) => { receipts.push(entry); },
      },
    );

    expect(result.stoppedHosts).toEqual([]);
    expect(result.closedLeases).toEqual(['L-stopped']);
    expect(result.outcomes.map((o) => [o.action, o.leaseId, o.ok])).toEqual([
      ['vm-stop', 'L-fail', false],
      ['lease-close', 'L-fail', false],
      ['lease-close', 'L-stopped', true],
    ]);
  });

  test('enforces never_auto host fence and exposes action/receipt write failures without silent loss', () => {
    const result = runGuardianVmStopTick(
      {
        leases: [drainingLease('L-protected', 'cloud-vm-protected')],
        cloud: new Map<string, CloudState>([['cloud-vm-protected', 'running']]),
        nowMs: NOW_MS,
        drainStaleMin: 30,
        neverAutoHosts: new Set(['cloud-vm-protected']),
      },
      {
        stopVm: () => {
          throw new Error('must not stop protected host');
        },
        closeLease: () => {
          throw new Error('must not close protected running lease');
        },
        recordAction: () => {
          throw new Error('action ledger unavailable');
        },
        recordReceipt: () => {
          throw new Error('receipt disk read-only');
        },
      },
    );

    expect(result.stoppedHosts).toEqual([]);
    expect(result.closedLeases).toEqual([]);
    expect(result.outcomes).toHaveLength(2);
    expect(result.outcomes.every((o) => o.ok === false && !o.actionRecorded && !o.receiptRecorded)).toBe(true);
    expect(result.failures).toEqual([
      'action-record:vm-stop:L-protected:action ledger unavailable',
      'receipt-record:vm-stop:L-protected:receipt disk read-only',
      'action-record:lease-close:L-protected:action ledger unavailable',
      'receipt-record:lease-close:L-protected:receipt disk read-only',
    ]);
  });
});
