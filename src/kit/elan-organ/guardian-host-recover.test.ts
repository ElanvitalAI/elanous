import { describe, expect, test } from 'bun:test';
import {
  runGuardianHostRecoverTick,
  type GuardianHostRecoverActionRecord,
  type GuardianHostRecoverReceipt,
  type HostProbeSnapshot,
} from './guardian-host-recover.js';

const NOW_MS = Date.UTC(2026, 11, 8, 11, 0, 0);

describe('GUARDIAN-ORGANS-FOUR-2: runGuardianHostRecoverTick', () => {
  test('unresponsive host fires host-recover and records action + receipt within one tick', () => {
    const actions: GuardianHostRecoverActionRecord[] = [];
    const receipts: GuardianHostRecoverReceipt[] = [];
    const recovered: string[] = [];

    const hosts: HostProbeSnapshot[] = [
      { host: 'minih', reachable: false, unreachableSinceMs: NOW_MS - 15 * 60_000, reason: 'ssh timeout' },
      { host: 'minim5', reachable: true },
      { host: 'mbp', reachable: false, reserved: true, reason: 'maintenance' },
      { host: 'aws2', reachable: false, unreachableSinceMs: NOW_MS - 60_000, reason: 'brief blip' },
    ];

    const result = runGuardianHostRecoverTick(
      { hosts, nowMs: NOW_MS, unreachableAfterMs: 10 * 60_000 },
      {
        recoverHost: (host) => {
          recovered.push(host.host);
          return { ok: true, line: `recovered ${host.host}` };
        },
        recordAction: (entry) => { actions.push(entry); },
        recordReceipt: (entry) => { receipts.push(entry); },
      },
    );

    expect(recovered).toEqual(['minih']);
    expect(result.recoveredHosts).toEqual(['minih']);
    expect(result.skippedHosts).toEqual(['minim5', 'mbp', 'aws2']);
    expect(result.failures).toEqual([]);
    expect(result.outcomes).toEqual([
      {
        action: 'host-recover',
        target: 'minih',
        ok: true,
        line: 'recovered minih',
        actionRecorded: true,
        receiptRecorded: true,
        writeErrors: [],
      },
    ]);
    expect(actions.map((a) => [a.action, a.target, a.kind, a.ok])).toEqual([['host-recover', 'minih', 'host', true]]);
    expect(receipts.map((r) => [r.action, r.target, r.kind, r.ok])).toEqual([['host-recover', 'minih', 'host', true]]);
  });

  test('never_auto and HQ hosts refuse without invoking recoverHost and expose write failures', () => {
    const attempted: string[] = [];
    const result = runGuardianHostRecoverTick(
      {
        hosts: [
          { host: 'mshq', reachable: false, hq: true, reason: 'hq unreachable' },
          { host: 'protected-host', reachable: false, reason: 'ssh down' },
          { host: 'msb1', reachable: false, reason: 'ssh down' },
        ],
        nowMs: NOW_MS,
        neverAutoHosts: new Set(['protected-host']),
      },
      {
        recoverHost: (host) => {
          attempted.push(host.host);
          throw new Error('tailscale reconnect failed');
        },
        recordAction: () => { throw new Error('action log readonly'); },
        recordReceipt: () => { throw new Error('receipt log readonly'); },
      },
    );

    expect(attempted).toEqual(['msb1']);
    expect(result.recoveredHosts).toEqual([]);
    expect(result.outcomes.map((o) => [o.target, o.ok, o.actionRecorded, o.receiptRecorded])).toEqual([
      ['mshq', false, false, false],
      ['protected-host', false, false, false],
      ['msb1', false, false, false],
    ]);
    expect(result.failures).toEqual([
      'action-record:host-recover:mshq:action log readonly',
      'receipt-record:host-recover:mshq:receipt log readonly',
      'action-record:host-recover:protected-host:action log readonly',
      'receipt-record:host-recover:protected-host:receipt log readonly',
      'action-record:host-recover:msb1:action log readonly',
      'receipt-record:host-recover:msb1:receipt log readonly',
    ]);
  });
});
