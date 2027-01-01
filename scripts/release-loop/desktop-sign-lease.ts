import { isIPv4 } from 'node:net';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { withOpsValues } from '../../src/kit/ops-values/reader.js';
import { loadVmPolicy, type VmLease } from '../../src/res-graphs/vm-lease.js';
import type { WinSignCommandRunner } from './desktop-win-sign-node.js';

const POLICY_FILE = 'release-win-sign-lease.yaml';
export const leasePolicy = parse(readFileSync(new URL('../../graphs/policies/' + POLICY_FILE, import.meta.url), 'utf8')) as {
  connect_attempts: number; connect_timeout_sec: number;
  provider: string; os: string; ttl: string; setup_timeout_ms: number; ssh_port: number; ssh_priority: number;
  installer: string; work_prefix: string; identity: string; known_hosts: string; setup: string;
};

/** A lease that never became a usable signer. It ends the step by name; it never turns into an unsigned installer. */
export class SigningLeaseError extends Error {
  constructor(readonly causeKind: string, detail: string) { super(`${causeKind}: ${detail}`); }
}

export interface LeaseWait { now(): number; sleep(ms: number): Promise<void>; log(line: string): void }
const realWait: LeaseWait = {
  now: Date.now,
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  log: line => console.error(line), // stdout carries the node verdict
};

/** Why no later tick can activate this row (undefined = still pending). A failed row below the attempt cap is retried by the next tick. */
function refusal(row: VmLease | undefined, maxAttempts: number): string | undefined {
  if (!row) return 'left the live ledger';
  if (row.stopRequestedAt || row.state === 'stopping' || row.state === 'stopped') return 'was stopped';
  if (row.state === 'failed' && row.attempts >= maxAttempts) return `failed ${row.attempts} times at step ${row.step ?? 'unknown'}`;
  if (row.state === 'evicted' && row.evictions > maxAttempts) return `was evicted ${row.evictions} times`;
  return undefined;
}

/**
 * Tick and re-read our own row until it is active. The bound is checked between ticks: killing a running tick would leave its
 * reconcile lock behind and block every other lease, so the wait can exceed the bound by at most the last tick.
 */
async function awaitActive(id: string, p: typeof leasePolicy, wait: LeaseWait, tick: () => void, list: () => VmLease[]): Promise<VmLease> {
  const maxAttempts = loadVmPolicy().caps.maxAttempts;
  const pauseMs = p.connect_timeout_sec * 1000;
  const startedAt = wait.now();
  for (;;) {
    // A busy guardian or an unrelated failed lease can make tick exit nonzero. Read our own row.
    tick();
    let rows: VmLease[] | undefined;
    try { rows = list(); } catch { /* an unreadable list says nothing about our row */ }
    const row = rows?.find(l => l.id === id);
    const waitedMs = wait.now() - startedAt;
    const waited = `${Math.round(waitedMs / 1000)}s of ${p.setup_timeout_ms / 1000}s`;
    // Raw provider errors stay in the lease ledger: this text reaches the public receipt.
    const size = row?.quotaFallbacks?.at(-1);
    const seen = !rows ? 'list unreadable' : `state=${row?.state ?? 'absent'}${row?.step ? ` step=${row.step}` : ''}${row?.attempts ? ` attempts=${row.attempts}/${maxAttempts}` : ''}${size ? ` size=${size.from}->${size.to}` : ''}`;
    const why = rows && refusal(row, maxAttempts);
    if (why) throw new SigningLeaseError('win-sign-lease-refused', `lease ${id} ${why} (${seen}, waited ${waited})`);
    if (row?.state === 'active') {
      wait.log(`[desktop-win-sign] lease ${id} active after ${waited}`);
      return row;
    }
    if (waitedMs + pauseMs > p.setup_timeout_ms) {
      throw new SigningLeaseError('win-sign-lease-timeout', `lease ${id} still pending (${seen}, waited ${waited})`);
    }
    wait.log(`[desktop-win-sign] lease ${id} pending: ${seen}, waited ${waited}`);
    await wait.sleep(pauseMs);
  }
}

// Own exactly the row returned by --no-apply. A guardian tick can also move unrelated leases.
export async function withSigningLease<T>(run: WinSignCommandRunner, eln: string, scratch: string,
  sign: (host: string, transport: WinSignCommandRunner) => Promise<T>, wait: LeaseWait = realWait,
  prepare?: () => T | undefined, startTick?: () => Promise<void>): Promise<T> {
  const p = withOpsValues(POLICY_FILE, leasePolicy) as typeof leasePolicy;
  const command = (bin: string, args: string[]) => {
    const result = run(bin, args, undefined, p.setup_timeout_ms);
    if (result.status !== 0) throw new Error('lease command failed');
    return result.stdout;
  };
  const lease = (...args: string[]) => command(eln, ['res', 'lease', ...args]);
  // The door refuses with a nonzero exit and the code in its JSON.
  const response = run(eln, ['res', 'lease', 'request', '--provider', p.provider, '--os', p.os, '--ttl', p.ttl,
    '--reason', 'desktop-win-sign', '--no-apply', '--json'], undefined, p.setup_timeout_ms);
  let request: { ok?: boolean; code?: unknown; lease?: { id?: unknown } } | null = null;
  try { request = JSON.parse(response.stdout); } catch { /* reported below */ }
  if (request?.ok === false && typeof request.code === 'string' && /^[a-z-]+$/.test(request.code)) {
    throw new SigningLeaseError('win-sign-lease-refused', `the lease door refused the request (${request.code})`);
  }
  if (response.status !== 0 || !request?.ok || typeof request.lease?.id !== 'string' || !/^V\d+[a-z]?$/.test(request.lease.id)) {
    throw new SigningLeaseError('win-sign-lease-request-failed', 'check res lease request and provider capacity');
  }
  const id = request.lease.id;
  let phase = 'activation';
  let failure: SigningLeaseError | undefined;
  let early = false;
  let startingTick: ReturnType<typeof spawn> | undefined;
  try {
    if (prepare) {
      // Do not kill a tick: it owns the reconcile lock. On early failure the guardian finishes cleanup.
      const tick = (startTick ? startTick() : new Promise<void>(resolve => {
        startingTick = spawn(eln, ['res', 'lease', 'vm-tick', '--json'], { stdio: 'ignore' });
        startingTick.on('error', () => resolve());
        startingTick.on('exit', () => resolve());
      })).catch(() => {});
      const prepared = prepare();
      if (prepared !== undefined) {
        early = true;
        startingTick?.unref();
        return prepared;
      }
      // Bound the initial reconcile by the same lease setup policy; leave its lock owner running for guardian recovery.
      await new Promise<void>(resolve => {
        // Stop waiting for the initial tick at the lease setup policy limit.
        const timeout = setTimeout(resolve, p.setup_timeout_ms);
        void tick.then(() => { clearTimeout(timeout); resolve(); }, () => { clearTimeout(timeout); resolve(); });
      });
    }
    const row = await awaitActive(id, p, wait,
      () => { run(eln, ['res', 'lease', 'vm-tick', '--json'], undefined, p.setup_timeout_ms); },
      () => JSON.parse(lease('list', '--json')).vms as VmLease[]);
    const ip = row.resources.ip;
    if (row.adopted || row.provider !== p.provider ||
        row.os !== p.os || row.reason !== 'desktop-win-sign' || !ip || !isIPv4(ip) || !row.resources.vm ||
        !row.resources.nsg || !row.adminSources.length || !/^[\w-]+$/.test(row.adminUser)) throw new Error();
    phase = 'setup';
    const key = join(scratch, p.identity);
    command('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
    const pub = readFileSync(key + '.pub', 'utf8').match(/^ssh-ed25519 [A-Za-z0-9+/=]+/)?.[0];
    if (!pub) throw new Error();
    const scope = ['--subscription', row.subscription, '-g', row.resourceGroup];
    const script = p.setup.replace('{publicKey}', pub).replace('{port}', String(p.ssh_port));
    const output = command('az', ['vm', 'run-command', 'invoke', ...scope, '-n', row.resources.vm,
      '--command-id', 'RunPowerShellScript', '--scripts', script, '--query', 'value[].message', '-o', 'tsv']);
    const hostKey = output.match(/SIGN_READY (ssh-ed25519 [A-Za-z0-9+/=]+)/)?.[1];
    if (!hostKey) throw new Error();
    const known = join(scratch, p.known_hosts);
    writeFileSync(known, ip + ' ' + hostKey + '\n', { mode: 0o600 });
    // Windows leases normally expose only RDP. Restrict SSH to the same guardian-approved admin sources.
    command('az', ['network', 'nsg', 'rule', 'create', ...scope, '--nsg-name', row.resources.nsg,
      '-n', 'sign-ssh', '--priority', String(p.ssh_priority), '--direction', 'Inbound', '--access', 'Allow',
      '--protocol', 'Tcp', '--source-address-prefixes', ...row.adminSources, '--destination-port-ranges', String(p.ssh_port)]);
    const options = ['-i', key, '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile="' + known + '"'];
    const host = row.adminUser + '@' + ip;
    phase = 'connect';
    command('ssh', [...options, '-o', 'BatchMode=yes', '-o', 'ConnectionAttempts=' + p.connect_attempts,
      '-o', 'ConnectTimeout=' + p.connect_timeout_sec, host, 'pwsh', '-NoProfile', '-NonInteractive',
      '-Command', 'Get-Command bun,node -ErrorAction Stop']);
    phase = 'sign';
    return await sign(host, (bin, args, ...rest) => {
      // SFTP treats backslashes as glob escapes. Keep the drive prefix on the Windows endpoint.
      const paths = bin === 'scp' ? args.map(a => a.startsWith(host + ':') ? a.replaceAll('\\', '/') : a) : args;
      return run(bin, bin === 'ssh' || bin === 'scp' ? [...options, ...paths] : args, ...rest);
    });
  } catch (error) {
    startingTick?.unref();
    failure = error instanceof SigningLeaseError ? error
      : new SigningLeaseError('win-sign-lease-' + phase + '-failed', 'check res lease ' + id);
    throw failure;
  } finally {
    try {
      if (early) {
        // A durable stop request interrupts provisioning at its next boundary; the guardian reaps the lease.
        lease('stop', id, '--no-apply');
      } else {
        lease('stop', id);
        const rows = JSON.parse(lease('list', '--all', '--json')).vms as VmLease[];
        if (!rows.some(row => row.id === id && row.state === 'stopped')) throw new Error();
      }
    } catch {
      const pending = 'Windows signing lease stop failed: ' + id + ' (guardian TTL cleanup pending)';
      // Keep the name of the first failure. A tick that still holds the door commonly delays the stop after a timeout.
      if (failure) failure.message += ' · ' + pending;
      else if (early) wait.log(pending);
      else throw new Error(pending);
    }
  }
}
