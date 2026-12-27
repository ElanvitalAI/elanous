import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  resourceFacts,
  type HostFact,
  type ResourceFacts,
} from '../resource-facts/index.js';
import {
  buildSshArgs,
  classifyHostExecOutcome,
  execOnHost,
  execOnRoutedHost,
  probeHost,
  probeRoutedHosts,
  readHostExecReceipts,
  type HostExecTransport,
} from './index.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function makeFacts(dir: string, hosts?: readonly HostFact[]): ResourceFacts {
  const base = resourceFacts({ policyFile: join(dir, 'none.json'), ledgerPath: join(dir, 'none.jsonl') });
  return {
    ...base,
    registryRead: true,
    retiredHosts: [],
    activeReservations: [],
    hosts: (hosts ?? [
      { host: 'worker-a', roles: ['test', 'gate'], paid: false, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      { host: 'worker-b', roles: ['test', 'gate'], paid: false, paidApproved: true, hq: false, health: 'healthy', priority: 2, ncpu: 8, note: null, source: 'ledger' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      { host: 'worker-down', roles: ['test', 'gate'], paid: false, paidApproved: true, hq: false, health: 'unhealthy', priority: 3, ncpu: 4, note: 'down', source: 'ledger' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      { host: 'hq-sim', roles: ['test', 'gate'], paid: false, paidApproved: true, hq: true, health: 'healthy', priority: 0, ncpu: 8, note: null, source: 'ledger' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    ] as HostFact[]).map(host => ({ ...host, diskFreeMb: 1_000_000, factsAt: new Date().toISOString() })), // not-policy: simulated available disk

  };
}

describe('kit/host-exec (KIT-HOST-EXEC)', () => {
  test('distinguishes ok, timeout, connect-failed, and command-failed into distinct structured receipts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-exec-unit-'));
    temps.push(dir);
    const ledger = join(dir, 'receipts.jsonl');
    let tick = Date.parse('2026-12-01T00:00:00.000Z');
    const now = () => {
      tick += 50; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      return tick;
    };

    const transport: HostExecTransport = ({ host, command }) => {
      if (command.includes('ok-cmd')) {
        return { exitCode: 0, signal: null, stdout: `hello from ${host}\n`, stderr: '' };
      }
      if (command.includes('slow-cmd')) {
        return { exitCode: null, signal: 'SIGTERM', stdout: 'partial', stderr: '', timedOut: true, errorCode: 'ETIMEDOUT' };
      }
      if (command.includes('down-cmd')) {
        return { exitCode: 255, signal: null, stdout: '', stderr: 'ssh: connect to host worker-b port 22: Connection refused\n' }; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      }
      return { exitCode: 2, signal: null, stdout: '', stderr: 'remote script failed\n' };
    };

    const facts = makeFacts(dir);
    const okR = execOnHost({ host: 'worker-a', purpose: 'pregate', command: 'ok-cmd', timeoutMs: 5_000 }, { transport, now, facts, receiptLedgerPath: ledger }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    const timeoutR = execOnHost({ host: 'worker-a', purpose: 'pregate', command: 'slow-cmd', timeoutMs: 1_500 }, { transport, now, facts, receiptLedgerPath: ledger }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    const connR = probeHost({ host: 'worker-b', purpose: 'pregate', command: 'down-cmd', timeoutMs: 2_000 }, { transport, now, facts, receiptLedgerPath: ledger }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    const failR = execOnHost({ host: 'worker-a', purpose: 'pregate', command: 'err-cmd', timeoutMs: 5_000 }, { transport, now, facts, receiptLedgerPath: ledger }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`

    expect(okR.status).toBe('ok');
    expect(okR.exitCode).toBe(0);
    expect(okR.stdout).toBe('hello from worker-a\n');
    expect(okR.stdoutSha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(okR.durationMs).toBe(50); // 출처: 내부 문서 `RFC-ONE-RUNTIME`

    expect(timeoutR.status).toBe('timeout');
    expect(timeoutR.signal).toBe('SIGTERM');
    expect(timeoutR.reason).toContain('timeout after 1500ms');

    expect(connR.kind).toBe('probe');
    expect(connR.status).toBe('connect-failed');
    expect(connR.exitCode).toBe(255); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(connR.reason).toContain('Connection refused');

    expect(failR.status).toBe('command-failed');
    expect(failR.exitCode).toBe(2);

    const rows = readHostExecReceipts(ledger);
    expect(rows.map(r => r.status)).toEqual(['ok', 'timeout', 'connect-failed', 'command-failed']);
  });

  test('delivers a bundle through transport stdin instead of remote command text', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-exec-stdin-')); temps.push(dir);
    let received: string | Uint8Array | undefined;
    const transport: HostExecTransport = request => { received = request.stdin; return { exitCode: 0, signal: null, stdout: 'ok', stderr: '' }; };
    const result = execOnHost({ host: 'worker-a', purpose: 'pregate', command: 'cat > bundle', stdin: 'bundle-bytes' }, { transport, facts: makeFacts(dir) });
    expect(result.status).toBe('ok');
    expect(received).toBe('bundle-bytes');
  });

  test('fail-closed host validation rejects HQ/unhealthy/unknown/invalid host before spawning ssh', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-exec-refuse-'));
    temps.push(dir);
    let calls = 0;
    const transport: HostExecTransport = () => {
      calls += 1;
      return { exitCode: 0, signal: null, stdout: 'should-not-run', stderr: '' };
    };
    const facts = makeFacts(dir);

    const hqRefused = execOnHost({ host: 'hq-sim', purpose: 'pregate', command: 'uname' }, { transport, facts });
    const unhealthyRefused = execOnHost({ host: 'worker-down', purpose: 'pregate', command: 'uname' }, { transport, facts });
    const unknownRefused = execOnHost({ host: 'ghost-host', purpose: 'pregate', command: 'uname' }, { transport, facts });
    const badAliasRefused = execOnHost({ host: 'bad host; rm -rf /', command: 'uname' }, { transport, facts });

    expect(hqRefused.status).toBe('host-refused');
    expect(unhealthyRefused.status).toBe('host-refused');
    expect(unknownRefused.status).toBe('host-refused');
    expect(badAliasRefused.status).toBe('host-refused');
    expect(calls).toBe(0);
  });

  test('execOnRoutedHost and probeRoutedHosts resolve targets from resource-facts without host literals', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-exec-route-'));
    temps.push(dir);
    const seen: string[] = [];
    const transport: HostExecTransport = ({ host }) => {
      seen.push(host);
      return { exitCode: 0, signal: null, stdout: `pong:${host}`, stderr: '' };
    };
    const facts = makeFacts(dir);
    const fakeProbe = (host: string) => ({ host, reachable: true, load1: 1, ncpu: 8, diskFreeMb: 1_000_000 }); // not-policy: simulated available disk
    const unknownDisk = execOnRoutedHost(
      { purpose: 'pregate', command: 'echo hi', pick: { probe: host => ({ host, reachable: true, load1: 1, ncpu: 8 }), leaseFull: new Set(), stateRoot: dir, inflight: {}, capacities: {}, recordDispatch: false } },
      { transport, facts: { ...facts, hosts: facts.hosts.map(host => ({ ...host, diskFreeMb: null })) } },
    );
    expect(unknownDisk.status).toBe('host-refused');
    expect(seen).toEqual([]);

    const routed = execOnRoutedHost(
      { purpose: 'pregate', command: 'echo hi', pick: { probe: fakeProbe, leaseFull: new Set(), stateRoot: dir, inflight: {}, capacities: {}, recordDispatch: false } },
      { transport, facts },
    );
    expect(routed.status).toBe('ok');
    expect(['worker-a', 'worker-b']).toContain(routed.host);

    const probes = probeRoutedHosts('pregate', 'printf ok', { timeoutMs: 2_000 }, { transport, facts }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(probes.map(p => p.host).sort()).toEqual(['worker-a', 'worker-b']);
    expect(probes.every(p => p.status === 'ok' && p.kind === 'probe')).toBe(true);
    expect(seen).not.toContain('hq-sim');
    expect(seen).not.toContain('worker-down');

    const emptyFacts = makeFacts(dir, [
      { host: 'worker-down', roles: ['test', 'gate'], paid: false, paidApproved: true, hq: false, health: 'unhealthy', priority: 1, ncpu: 4, note: 'down', source: 'ledger' }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    ]);
    const none = execOnRoutedHost(
      { purpose: 'pregate', command: 'echo hi', pick: { probe: fakeProbe, leaseFull: new Set(), stateRoot: dir, inflight: {}, capacities: {}, recordDispatch: false } },
      { transport, facts: emptyFacts },
    );
    expect(none.status).toBe('host-refused');
    expect(none.reason).toContain('no routable host');
  });

  test('buildSshArgs sets BatchMode + ConnectTimeout and output clamping preserves full digest', () => {
    const args = buildSshArgs('worker-a', 'uptime', 7); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(args).toContain('BatchMode=yes');
    expect(args).toContain('ConnectTimeout=7');
    expect(args.at(-2)).toBe('worker-a');
    expect(args.at(-1)).toBe('uptime');

    const bigOut = 'x'.repeat(1024); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    const r = execOnHost(
      { host: 'worker-a', command: 'cat big', maxOutputBytes: 256 }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      { transport: () => ({ exitCode: 0, signal: null, stdout: bigOut, stderr: '' }) },
    );
    expect(r.stdoutTruncated).toBe(true);
    expect(Buffer.byteLength(r.stdout, 'utf8')).toBe(256); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(classifyHostExecOutcome({ exitCode: 124, signal: null, stdout: '', stderr: '' }, 5_000).status).toBe('timeout'); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
  });
});
