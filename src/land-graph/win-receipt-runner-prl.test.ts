import { expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseParallels } from '../ux-sim/sim-world/land/win-test-host-parallels-register.js';
import { pickTarget, runnerPolicy, x64Sensitive } from './win-receipt-runner.js';
import { baseSnapshot, prlVmLock, prlVmLockScript, releasePrlVmLock, type CarrierSh } from './win-scenario-prlctl-transport.js';

const host = (name: string, tags: string[]) => ({ host: name, tags, roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' as const });

// Parallels transport runs on a POSIX carrier, not inside the Windows guest.
const carrierTest = test.skipIf(process.platform === 'win32');

carrierTest('WIN-TEST-HOST-PARALLELS-REGISTER: revert → test → revert → suspend · vm-busy waits · x64, missing base and a visible home share refused · failed restore no receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-prl-'));
  try {
    expect(await exerciseParallels(root)).toEqual({ x64: 'x64-wait', missing: 'prl-base-snapshot-missing', busy: 'vm-busy',
      pass: 'pass', exposed: 'host-not-prepared:home_share', stale: 'prl-lock-stale',
      unreadable: 'prl-lock-unreadable', red: 'fail', restore: 'prl-restore' });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('pickTarget: a VM carrier is the default · x64 rows go to a non-arm64 Windows host or wait', () => {
  const p = runnerPolicy();
  const carrier = host('c1', ['role:win-test', 'arch:arm64', `${p.prl.vm_tag}:vm1`, `${p.prl.snapshot_tag}:base`]);
  const win = host('w1', [p.host_tag, 'role:win-test']);
  expect(pickTarget([win, carrier], p, false)).toEqual({ kind: 'prl', host: 'c1', vm: 'vm1', snapshot: 'base', arch: 'arm64' });
  // WIN-REAL-MACHINE-ARM64-DEFAULT-V2: an arm64 carrier wins even when an
  // untagged carrier appeared first in the host census.
  const untagged = host('c0', ['role:win-test', `${p.prl.vm_tag}:vm0`, `${p.prl.snapshot_tag}:base`]);
  expect(pickTarget([untagged, carrier], p, false)).toEqual({ kind: 'prl', host: 'c1', vm: 'vm1', snapshot: 'base', arch: 'arm64' });
  // x64 needs a CONFIRMED x86_64 host: unknown arch waits, x86_64 runs
  expect(pickTarget([win, carrier], p, true)).toEqual({ reason: 'x64-wait' });
  const x86 = host('w2', [p.host_tag, 'role:win-test', 'arch:x86_64']);
  expect(pickTarget([win, carrier, x86], p, true)).toEqual({ kind: 'ssh', host: 'w2', arch: 'x86_64' });
  expect(pickTarget([carrier], p, true)).toEqual({ reason: 'x64-wait' });
  // a VM name with spaces is a valid target («Windows 11»)
  expect(pickTarget([host('c3', ['role:win-test', `${p.prl.vm_tag}:Windows 11`, `${p.prl.snapshot_tag}:base`])], p, false))
    .toMatchObject({ kind: 'prl', vm: 'Windows 11' });
  expect(pickTarget([], p, false)).toEqual({ reason: 'no-host' });
  // without role:win-test a carrier is not a target (os:macos alone never is)
  expect(pickTarget([host('c2', ['arch:arm64', `${p.prl.vm_tag}:vm1`, `${p.prl.snapshot_tag}:base`])], p, false)).toEqual({ reason: 'no-host' });
  const pr = { files: ['src/platform/win-device.ts'], title: 't', body: '' };
  expect(x64Sensitive(pr, p)).toBe(false);
  expect(x64Sensitive({ ...pr, labels: p.prl.x64_sensitive.labels }, p)).toBe(true);
  expect(x64Sensitive({ ...pr, body: p.prl.x64_sensitive.markers[0] }, p)).toBe(true);
});

test('pickTarget: arm64 preference and x64 absence remain distinct', () => {
  const p = runnerPolicy();
  const first = host('c0', ['role:win-test', 'arch:x86_64', `${p.prl.vm_tag}:vm0`, `${p.prl.snapshot_tag}:base`]);
  const arm = host('c1', ['role:win-test', 'arch:arm64', `${p.prl.vm_tag}:vm1`, `${p.prl.snapshot_tag}:base`]);
  expect(pickTarget([first, arm], p, false)).toEqual({ kind: 'prl', host: 'c1', vm: 'vm1', snapshot: 'base', arch: 'arm64' });
  expect(pickTarget([], p, true)).toEqual({ reason: 'no-host' });
  expect(pickTarget([first, arm], p, true)).toEqual({ reason: 'x64-wait' });
});

test('baseSnapshot finds the base by name only · missing / duplicate / unreadable never create anything', () => {
  const seen: string[][] = [];
  const run = (out: string, status = 0) => (args: string[]) => { seen.push(args); return { status, stdout: out }; };
  const list = JSON.stringify({ '{a1}': { name: 'user' }, '{b2}': { name: 'base' } });
  expect(baseSnapshot(run(list), 'vm', 'base')).toEqual({ id: '{b2}' });
  expect(baseSnapshot(run(list), 'vm', 'other')).toEqual({ reason: 'prl-base-snapshot-missing' });
  expect(baseSnapshot(run(JSON.stringify({ '{a}': { name: 'base' }, '{b}': { name: 'base' } })), 'vm', 'base')).toEqual({ reason: 'prl-base-snapshot-ambiguous' });
  expect(baseSnapshot(run('not json'), 'vm', 'base')).toEqual({ reason: 'prl-snapshot-list' });
  expect(baseSnapshot(run('', 1), 'vm', 'base')).toEqual({ reason: 'prl-snapshot-list' });
  expect(seen.every(a => a[0] === 'snapshot-list')).toBe(true);
});

carrierTest('prlVmLock: carrier-side atomic lock keyed by VM UUID · owner token release · stale = fail-closed', () => {
  const home = mkdtempSync(join(tmpdir(), 'win-prl-lock-'));
  try {
    const sh: CarrierSh = cmd => { const r = spawnSync('sh', ['-c', cmd], { encoding: 'utf8', env: { NODE_ENV: 'test' as const, PATH: process.env.PATH, HOME: home } }); return { status: r.status, stdout: r.stdout }; };
    const uuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const run = (args: string[]) => ({ status: 0, stdout: args[0] === 'list' ? `ID: {${uuid.toUpperCase()}}\nName: Windows 11\n` : '' });
    const o = { run, sh, dir: '.eln-prl-locks', ttlSec: 3600 };
    const a = prlVmLock({ vm: 'Windows 11' }, o);
    expect('unlock' in a && a.key).toBe(uuid);
    expect(prlVmLock({ vm: `{${uuid}}` }, o)).toEqual({ reason: 'vm-busy' });   // name and UUID = one VM
    // release only with our token: a foreign owner file survives a stale unlock
    const dir = join(home, '.eln-prl-locks', uuid);
    writeFileSync(join(dir, 'owner'), 'someone-else');
    expect(releasePrlVmLock(sh, { id: uuid, token: '11111111-1111-4111-8111-111111111111', dir: '.eln-prl-locks' })).toBe(false);
    if ('unlock' in a) a.unlock();
    expect(existsSync(dir)).toBe(true);
    // fail-closed: a stale lock (older than ttl) is reported, never moved or deleted
    const old = new Date(Date.now() - 2 * 3600_000);
    utimesSync(dir, old, old);
    expect(prlVmLock({ vm: 'Windows 11' }, o)).toEqual({ reason: 'prl-lock-stale' });
    expect(readFileSync(join(dir, 'owner'), 'utf8')).toBe('someone-else');
    rmSync(dir, { recursive: true });   // OP's hand step
    const b = prlVmLock({ vm: 'Windows 11' }, o);
    expect('unlock' in b).toBe(true);
    if ('unlock' in b) b.unlock();
    expect(existsSync(dir)).toBe(false);
    // unknown VM → no lock at all
    expect(prlVmLock({ vm: 'x' }, { ...o, run: () => ({ status: 1, stdout: '' }) })).toEqual({ reason: 'prl-vm-unknown' });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

carrierTest('prlVmLock race: 8 separate processes acquire at once → exactly one wins · the rest busy · the winner token stays', async () => {
  const home = mkdtempSync(join(tmpdir(), 'win-prl-race-'));
  try {
    const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const tokens = Array.from({ length: 8 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`);
    const words = await Promise.all(tokens.map(tok => new Promise<string>((done, fail) => {
      const c = spawn('sh', ['-c', prlVmLockScript('.eln-prl-locks', id, tok, 3600)], { env: { NODE_ENV: 'test' as const, PATH: process.env.PATH, HOME: home } });
      let out = ''; c.stdout.on('data', d => { out += d; }); c.on('error', fail); c.on('close', () => done(out.trim()));
    })));
    expect(words.filter(w => w === 'got').length).toBe(1);
    expect(words.filter(w => w === 'busy').length).toBe(7);
    const winner = tokens[words.indexOf('got')];
    expect(readFileSync(join(home, '.eln-prl-locks', id, 'owner'), 'utf8')).toBe(winner!);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
