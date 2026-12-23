import { test, expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeHost, writeServiceHost } from '../resource-ledger/host-registry.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/RETIRED-HOST-LEAVES-LEASE-LIST.js';
import { issueStaticLease, lockStaticLeases, readStaticLeaseRecords, removeRetiredHostStaticLeases, renewAllowedStaticLeases, renewStaticLease, STATIC_LEASE_POLICY_FILE, STATIC_LEASE_LEDGER_DIR, STATIC_LEASE_RENEW_FRACTION } from './static-lease.js';

test('retire removes only that host, revokes each item, and cannot be renewed or re-applied', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-retire-'));
  const host = `sim-${randomUUID()}`; const other = `sim-${randomUUID()}`;
  const path = join(root, STATIC_LEASE_POLICY_FILE); const ledgerPath = join(root, 'world.jsonl');
  writeFileSync(path, JSON.stringify({ items: { 'brain-relay': { allowedHosts: [host, other] }, zai: { allowedHosts: [host, other] } } }), { mode: 0o644 });
  let now = Date.now(); let installs = 0;
  const deps = { configDir: () => root, now: () => now, readSourceValue: async () => 'fixture', spotHost: () => false,
    tailnetStatus: () => ({ Peer: { fixture: { HostName: host, DNSName: host } } }),
    ssh: (_dest: string, _script: string, stdin: string) => { if ((JSON.parse(stdin) as { op?: unknown }).op !== 'revoke') installs++; return { status: 0 }; }, log: () => {} };
  const first = await issueStaticLease({ id: 'brain-relay', to: host }, deps);
  const second = await issueStaticLease({ id: 'zai', to: host }, deps);
  expect(first.ok && second.ok).toBe(true);
  if (!first.ok || !second.ok) throw new Error('fixture issue failed');
  expect(writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath }).result).toBe('applied');
  expect(writeHost({ op: 'retire', host, by: randomUUID(), reason: 'fixture' }, { ledgerPath, leaseDeps: deps }).result).toBe('proposed');
  expect(readStaticLeaseRecords(root).every(r => !r.revokedAt)).toBe(true);
  expect(writeHost({ op: 'retire', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath, leaseDeps: deps }).result).toBe('applied');
  expect(writeHost({ op: 'retire', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath, leaseDeps: deps }).result).toBe('noop');
  const policy = JSON.parse(readFileSync(path, 'utf8')) as { items: Record<string, { allowedHosts: string[] }> };
  expect(policy.items['brain-relay']?.allowedHosts).toEqual([other]);
  expect(policy.items.zai?.allowedHosts).toEqual([other]);
  expect(readStaticLeaseRecords(root).every(r => !!r.revokedAt)).toBe(true);
  now = Date.parse(first.record.expiresAt) - first.record.ttlMs * (1 - STATIC_LEASE_RENEW_FRACTION);
  const before = installs;
  expect(await renewAllowedStaticLeases({ id: 'brain-relay' }, deps)).toEqual([]);
  expect(installs).toBe(before);
});

test('malformed policy refuses retirement and is never rewritten as an empty allowlist', () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-retire-')); const host = `sim-${randomUUID()}`;
  const path = join(root, STATIC_LEASE_POLICY_FILE); const ledgerPath = join(root, 'world.jsonl');
  const deps = { configDir: () => root };
  expect(writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath }).result).toBe('applied');
  writeFileSync(path, '{', { mode: 0o600 });
  expect(() => writeHost({ op: 'retire', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath, leaseDeps: deps })).toThrow();
  expect(readFileSync(path, 'utf8')).toBe('{');
  expect(writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath }).result).toBe('noop');
});


test('unreachable revocation is pending and retry completes after the transport recovers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-retire-')); const host = `sim-${randomUUID()}`;
  const path = join(root, STATIC_LEASE_POLICY_FILE); const ledgerPath = join(root, 'world.jsonl');
  writeFileSync(path, JSON.stringify({ items: { 'brain-relay': { allowedHosts: [host] } } }), { mode: 0o600 });
  let reachable = false;
  const deps = { configDir: () => root, readSourceValue: async () => 'fixture', spotHost: () => false,
    tailnetStatus: () => ({ Peer: { fixture: { HostName: host, DNSName: host } } }),
    ssh: (_dest: string, _script: string, stdin: string) => ({ status: (JSON.parse(stdin) as { op?: unknown }).op === 'revoke' && !reachable ? null : 0 }), log: () => {} };
  expect((await issueStaticLease({ id: 'brain-relay', to: host }, deps)).ok).toBe(true);
  expect(writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath }).result).toBe('applied');
  expect(() => writeHost({ op: 'retire', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath, leaseDeps: deps })).toThrow();
  expect(readStaticLeaseRecords(root)[0]?.revokePending).toBe(true);
  expect((JSON.parse(readFileSync(path, 'utf8')) as { items: Record<string, { allowedHosts: string[] }> }).items['brain-relay']?.allowedHosts).toEqual([]);
  expect(await renewAllowedStaticLeases({ id: 'brain-relay' }, deps)).toMatchObject([{ ok: false, reason: 'transport-failed', target: host }]);
  reachable = true;
  expect(await renewAllowedStaticLeases({ id: 'brain-relay' }, deps)).toEqual([]);
  expect(readStaticLeaseRecords(root)[0]?.revokedAt).toBeDefined();
  expect(writeHost({ op: 'retire', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath, leaseDeps: deps }).result).toBe('noop');
});


test('a broken ledger never counts as zero and retry resumes after the interruption', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-retire-')); const host = `sim-${randomUUID()}`;
  const policyPath = join(root, STATIC_LEASE_POLICY_FILE); const ledgerPath = join(root, 'world.jsonl');
  writeFileSync(policyPath, JSON.stringify({ items: { 'brain-relay': { allowedHosts: [host] } } }), { mode: 0o600 });
  const records = join(root, STATIC_LEASE_LEDGER_DIR); mkdirSync(records, { recursive: true });
  const broken = join(records, `${randomUUID()}.json`); writeFileSync(broken, '{');
  const deps = { configDir: () => root };
  expect(writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath }).result).toBe('applied');
  expect(() => writeHost({ op: 'retire', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath, leaseDeps: deps })).toThrow();
  expect((JSON.parse(readFileSync(policyPath, 'utf8')) as { items: Record<string, { allowedHosts: string[] }> }).items['brain-relay']?.allowedHosts).toEqual([]);
  await expect(renewAllowedStaticLeases({ id: 'brain-relay' }, deps)).rejects.toThrow();
  unlinkSync(broken);
  expect(writeHost({ op: 'retire', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath, leaseDeps: deps }).result).toBe('applied');
});


test('the registry remains writable while a retired host is being contacted', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-retire-')); const host = `sim-${randomUUID()}`; const other = `sim-${randomUUID()}`;
  const path = join(root, STATIC_LEASE_POLICY_FILE); const ledgerPath = join(root, 'world.jsonl');
  writeFileSync(path, JSON.stringify({ items: { 'brain-relay': { allowedHosts: [host] } } }), { mode: 0o600 });
  let concurrent = '';
  const deps = { configDir: () => root, readSourceValue: async () => 'fixture', spotHost: () => false,
    tailnetStatus: () => ({ Peer: { fixture: { HostName: host, DNSName: host } } }),
    ssh: (_dest: string, _script: string, stdin: string) => {
      if ((JSON.parse(stdin) as { op?: unknown }).op === 'revoke') concurrent = writeHost({ op: 'add', host: other, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath }).result;
      return { status: 0 };
    }, log: () => {} };
  expect((await issueStaticLease({ id: 'brain-relay', to: host }, deps)).ok).toBe(true);
  expect(writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath }).result).toBe('applied');
  expect(writeHost({ op: 'retire', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath, leaseDeps: deps }).result).toBe('applied');
  expect(concurrent).toBe('applied');
});


test('service retirement retries a pending revoke after the registry row is already retired', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-retire-')); const host = `sim-${randomUUID()}`;
  const path = join(root, STATIC_LEASE_POLICY_FILE); const ledgerPath = join(root, 'world.jsonl');
  writeFileSync(path, JSON.stringify({ items: { 'brain-relay': { allowedHosts: [host] } } }), { mode: 0o600 });
  let reachable = false;
  const deps = { configDir: () => root, readSourceValue: async () => 'fixture', spotHost: () => false,
    tailnetStatus: () => ({ Peer: { fixture: { HostName: host, DNSName: host } } }),
    ssh: (_dest: string, _script: string, stdin: string) => ({ status: (JSON.parse(stdin) as { op?: unknown }).op === 'revoke' && !reachable ? null : 0 }), log: () => {} };
  expect((await issueStaticLease({ id: 'brain-relay', to: host }, deps)).ok).toBe(true);
  writeServiceHost(host, 'gcp', true, randomUUID(), { ledgerPath });
  expect(() => writeServiceHost(host, 'gcp', false, randomUUID(), { ledgerPath, leaseDeps: deps })).toThrow();
  expect(readStaticLeaseRecords(root)[0]?.revokePending).toBe(true);
  expect(() => writeServiceHost(host, 'aws', false, randomUUID(), { ledgerPath, leaseDeps: deps })).toThrow();
  expect(readStaticLeaseRecords(root)[0]?.revokePending).toBe(true);
  reachable = true;
  expect(() => writeServiceHost(host, 'gcp', false, randomUUID(), { ledgerPath, leaseDeps: deps })).not.toThrow();
  expect(readStaticLeaseRecords(root)[0]?.revokedAt).toBeDefined();
});


test('renewal distinguishes an explicitly empty allowlist from absent, empty, or malformed policy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-retire-')); const path = join(root, STATIC_LEASE_POLICY_FILE);
  const deps = { configDir: () => root };
  await expect(renewAllowedStaticLeases({ id: 'brain-relay' }, deps)).rejects.toThrow();
  writeFileSync(path, '', { mode: 0o600 });
  await expect(renewAllowedStaticLeases({ id: 'brain-relay' }, deps)).rejects.toThrow();
  for (const allowedHosts of [['unknown'], [''], [null]]) {
    writeFileSync(path, JSON.stringify({ items: { 'brain-relay': { allowedHosts } } }));
    await expect(renewAllowedStaticLeases({ id: 'brain-relay' }, deps)).rejects.toThrow();
  }
  writeFileSync(path, JSON.stringify({ items: { 'brain-relay': { allowedHosts: [] } } }));
  expect(await renewAllowedStaticLeases({ id: 'brain-relay' }, deps)).toEqual([]);
});

test('interruption right after policy save still revokes all existing leases on restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-retire-')); const host = `sim-${randomUUID()}`;
  const path = join(root, STATIC_LEASE_POLICY_FILE); const ledgerPath = join(root, 'world.jsonl');
  writeFileSync(path, JSON.stringify({ items: { 'brain-relay': { allowedHosts: [host] }, zai: { allowedHosts: [host] } } }), { mode: 0o600 });
  const baseDeps = { configDir: () => root, readSourceValue: async () => 'fixture', spotHost: () => false,
    tailnetStatus: () => ({ Peer: { fixture: { HostName: host, DNSName: host } } }),
    ssh: () => ({ status: 0 }), log: () => {} };
  expect((await issueStaticLease({ id: 'brain-relay', to: host }, baseDeps)).ok).toBe(true);
  expect((await issueStaticLease({ id: 'zai', to: host }, baseDeps)).ok).toBe(true);
  expect(writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath }).result).toBe('applied');
  expect(() => writeHost({ op: 'retire', host, by: 'GUARDIAN', reason: 'fixture' }, {
    ledgerPath,
    leaseDeps: { ...baseDeps, onPolicySaved: () => { throw new Error('interrupted after policy save'); } },
  })).toThrow('interrupted after policy save');
  expect(await renewAllowedStaticLeases({ id: 'brain-relay' }, baseDeps)).toEqual([]);
  expect(readStaticLeaseRecords(root).every(r => !!r.revokedAt)).toBe(true);
});

test('clearPendingRetiredHost waits for lease lock and preserves concurrent pendingRetiredHosts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-retire-'));
  const hostA = `sim-a-${randomUUID()}`; const hostB = `sim-b-${randomUUID()}`;
  const path = join(root, STATIC_LEASE_POLICY_FILE);
  writeFileSync(path, JSON.stringify({ items: { 'brain-relay': { allowedHosts: [] } }, pendingRetiredHosts: [hostA] }), { mode: 0o600 });
  const deps = { configDir: () => root };
  const release = lockStaticLeases(deps);
  let state = 'waiting';
  const renewPromise = renewAllowedStaticLeases({ id: 'brain-relay' }, deps).then(() => { state = 'done'; });
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(state).toBe('waiting');
  removeRetiredHostStaticLeases(hostB, deps);
  release();
  await renewPromise;
  const policy = JSON.parse(readFileSync(path, 'utf8')) as { pendingRetiredHosts?: string[] };
  expect(policy.pendingRetiredHosts).toEqual([hostB]);
});

test('retired spot host cannot be issued or renewed brain-relay key by name or IP even when fleet still marks it spot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-retire-')); const host = `sim-${randomUUID()}`;
  const spotIp = '100.64.0.99';
  const path = join(root, STATIC_LEASE_POLICY_FILE); const ledgerPath = join(root, 'world.jsonl');
  const seatDir = join(root, 'seat');
  const fleetDir = join(seatDir, 'RES', 'graph-state', 'spot-workers');
  mkdirSync(fleetDir, { recursive: true });
  writeFileSync(join(fleetDir, 'fleet.json'), JSON.stringify({ workers: [{ host, market: 'spot', tailnetIp: spotIp }] }));
  writeFileSync(path, JSON.stringify({ items: { 'brain-relay': { allowedHosts: [] } } }), { mode: 0o600 });
  const prevSeat = process.env.ELANOUS_SEAT_STATE;
  process.env.ELANOUS_SEAT_STATE = seatDir;
  try {
    let now = Date.now();
    const deps = { configDir: () => root, ledgerPath, now: () => now,
      spotKey: () => ({ backends: ['openai'], ttlMs: 3600_000 }),
      tailnetStatus: () => ({ Peer: { fixture: { HostName: host, DNSName: host, TailscaleIPs: [spotIp] } } }),
      ssh: () => ({ status: 0 }), log: () => {} };
    const issued = await issueStaticLease({ id: 'brain-relay', to: host }, deps);
    expect(issued.ok).toBe(true);
    if (!issued.ok) throw new Error('fixture spot issue failed');
    expect(writeHost({ op: 'add', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath }).result).toBe('applied');
    expect(writeHost({ op: 'retire', host, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath, leaseDeps: deps }).result).toBe('applied');
    expect(readStaticLeaseRecords(root).every(r => !!r.revokedAt)).toBe(true);
    const reissuedByIp = await issueStaticLease({ id: 'brain-relay', to: spotIp }, deps);
    expect(reissuedByIp.ok).toBe(false);
    if (!reissuedByIp.ok) {
      expect(reissuedByIp.reason).toBe('not-allowlisted');
      expect(reissuedByIp.detail).toContain('폐기되었다');
    }
    const reissuedByName = await issueStaticLease({ id: 'brain-relay', to: host }, deps);
    expect(reissuedByName.ok).toBe(false);
    now = Date.parse(issued.record.expiresAt) - issued.record.ttlMs * (1 - STATIC_LEASE_RENEW_FRACTION);
    const renewedByName = await renewStaticLease({ id: 'brain-relay', to: host, leaseId: issued.record.leaseId }, deps);
    expect(renewedByName.ok).toBe(false);
    const renewedByIp = await renewStaticLease({ id: 'brain-relay', to: spotIp, leaseId: issued.record.leaseId }, deps);
    expect(renewedByIp.ok).toBe(false);
    if (!renewedByIp.ok) {
      expect(renewedByIp.reason).toBe('not-allowlisted');
      expect(renewedByIp.detail).toContain('폐기되었다');
    }
  } finally {
    if (prevSeat === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = prevSeat;
  }
});

test('supervisor scenario restores prior configDir override and source across consecutive runs', async () => {
  const scenario = simWorldScenarios[0]!;
  const prevOverride = getElanousConfigDirOverride();
  const prevSource = getElanousConfigDirOverrideSource();
  const customRoot = mkdtempSync(join(tmpdir(), 'prior-config-'));
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-universe-'));
  try {
    setElanousConfigDir(customRoot, 'flag');
    const first = await scenario.run({ universeRoot, recorder: { event: () => {} } } as unknown as Parameters<typeof scenario.run>[0]);
    expect(first.ok).toBe(true);
    expect(getElanousConfigDirOverride()).toBe(customRoot);
    expect(getElanousConfigDirOverrideSource()).toBe('flag');

    resetElanousConfigDir();
    const second = await scenario.run({ universeRoot, recorder: { event: () => {} } } as unknown as Parameters<typeof scenario.run>[0]);
    expect(second.ok).toBe(true);
    expect(getElanousConfigDirOverride()).toBeUndefined();
    expect(getElanousConfigDirOverrideSource()).toBeUndefined();
  } finally {
    if (prevOverride === undefined) resetElanousConfigDir();
    else setElanousConfigDir(prevOverride, prevSource);
  }
});

test('default call resolves tailnet MagicDNS alias to retired registry host even when fleet hostname differs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-retire-alias-'));
  const fleetHost = `sim-fleet-${randomUUID()}`;
  const regHost = `sim-reg-${randomUUID()}`;
  const spotIp = '100.64.0.88';
  const ledgerPath = join(root, 'world.jsonl');
  const seatDir = join(root, 'seat');
  const fleetDir = join(seatDir, 'RES', 'graph-state', 'spot-workers');
  const binDir = join(root, 'bin');
  mkdirSync(fleetDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(root, STATIC_LEASE_POLICY_FILE), JSON.stringify({ items: { 'brain-relay': { allowedHosts: [] } } }), { mode: 0o600 });
  writeFileSync(join(fleetDir, 'fleet.json'), JSON.stringify({ workers: [{ host: fleetHost, market: 'spot', tailnetIp: spotIp }] }));
  const tailscaleBin = join(binDir, 'tailscale');
  writeFileSync(tailscaleBin, `#!/bin/sh\necho '${JSON.stringify({
    BackendState: 'Running',
    Peer: { fixture: { HostName: regHost, DNSName: `${fleetHost}.tailnet.ts.net.`, TailscaleIPs: [spotIp], Online: true } },
  })}'\n`);
  chmodSync(tailscaleBin, 0o755);
  const prevSeat = process.env.ELANOUS_SEAT_STATE;
  const prevPath = process.env.PATH;
  process.env.ELANOUS_SEAT_STATE = seatDir;
  process.env.PATH = `${binDir}:${prevPath ?? ''}`;
  try {
    let now = Date.now();
    // Deliberately omit deps.tailnetStatus, deps.spotHost, and deps.retiredHost to exercise default resolveDeps().
    const deps = { configDir: () => root, ledgerPath, now: () => now, spotKey: () => ({ backends: ['openai'], ttlMs: 3600_000 }), ssh: () => ({ status: 0 }), log: () => {} };
    const beforeRetire = await issueStaticLease({ id: 'brain-relay', to: fleetHost }, deps);
    expect(beforeRetire.ok).toBe(true);
    if (!beforeRetire.ok) throw new Error('fixture issue before retire failed');
    expect(writeHost({ op: 'add', host: regHost, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath }).result).toBe('applied');
    expect(writeHost({ op: 'retire', host: regHost, by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath, leaseDeps: deps }).result).toBe('applied');
    const afterByShort = await issueStaticLease({ id: 'brain-relay', to: fleetHost }, deps);
    expect(afterByShort.ok).toBe(false);
    const afterByFqdn = await issueStaticLease({ id: 'brain-relay', to: `${fleetHost}.tailnet.ts.net` }, deps);
    expect(afterByFqdn.ok).toBe(false);
    now = Date.parse(beforeRetire.record.expiresAt) - beforeRetire.record.ttlMs * (1 - STATIC_LEASE_RENEW_FRACTION);
    const renewed = await renewStaticLease({ id: 'brain-relay', to: fleetHost, leaseId: beforeRetire.record.leaseId }, deps);
    expect(renewed.ok).toBe(false);
  } finally {
    if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
    if (prevSeat === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = prevSeat;
  }
});
