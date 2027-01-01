import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { breakDeadLock, fileSlotPorts, loadTscRadiusPolicy, pidIdentity } from './live.js';
import { lockStage } from '../../platform/windows-uv-lock.js';
import { parseProbe } from '../host-readiness/index.js';
import { countTscLocks, type HostSweepResult } from '../host-readiness/live.js';
import { resourceProbes } from '../host-readiness/resource-probes.js';
import { acquireSlot } from './index.js';

const wait = (child: ReturnType<typeof spawn>) => new Promise<number | null>((resolve, reject) => {
  child.on('error', reject); child.on('exit', resolve);
});

test('a live holder keeps its lock at any age; a dead holder or a reused pid loses it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsc-lock-'));
  try {
    const lock = join(dir, 'ledger.lock'), logs: string[] = [];
    const ports = fileSlotPorts({ ...loadTscRadiusPolicy().slots, dir }, l => logs.push(l), true);
    expect(ports.lock()).toBe(true);
    const mine = readFileSync(lock, 'utf8');
    expect(mine).toBe(`${process.pid} ${pidIdentity(process.pid)}`);
    expect(ports.lock()).toBe(false);
    expect(readFileSync(lock, 'utf8')).toBe(mine);
    ports.unlock();
    writeFileSync(lock, String(process.pid));      // written by an older install
    expect([ports.lock(), existsSync(lock)]).toEqual([false, true]);
    writeFileSync(lock, '');                       // an older install, between create and write
    expect([ports.lock(), existsSync(lock)]).toEqual([false, true]);
    const recovers = () => { expect([ports.lock(), ports.lock()]).toEqual([false, true]); ports.unlock(); };
    utimesSync(lock, new Date(0), new Date(0)); recovers();          // killed there (12-22, 14 h)
    writeFileSync(lock, '999999999'); recovers();
    expect(readFileSync(`${lock}.dead`, 'utf8')).toBe('999999999');
    writeFileSync(lock, `${process.pid} other-boot:1`); recovers();  // same pid, another process
    writeFileSync(lock, String(process.pid)); utimesSync(lock, new Date(0), new Date(0)); recovers();   // older than this process
    expect(logs).toHaveLength(4);
    expect(readdirSync(dir).sort()).toEqual(['ledger.lock.dead', 'ledger.lock.recovery.lock']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('only one breaker at a time may judge and move a lock', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsc-lock-'));
  try {
    const lock = join(dir, 'ledger.lock'); writeFileSync(lock, '999999999'); writeFileSync(`${lock}.recovery.lock`, '');
    const release = lockStage(`${lock}.recovery`, false)!;
    expect([breakDeadLock(lock, 0), existsSync(lock)]).toEqual([false, true]);
    release();
    expect([breakDeadLock(lock, 0), existsSync(lock)]).toEqual([true, false]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a holder stuck inside the lock is refused by name after lock_stale_sec, not after the whole wait', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsc-lock-'));
  try {
    const policy = { ...loadTscRadiusPolicy().slots, dir }, logs: string[] = [];
    let now = 0;
    const ports = { ...fileSlotPorts(policy, l => logs.push(l), true), now: () => now, sleep: (ms: number) => { now += ms; } };
    writeFileSync(join(dir, 'ledger.lock'), `${process.pid} ${pidIdentity(process.pid)}`);
    const r = acquireSlot('affected', { pid: process.pid, owner: 'waiter' }, ports, policy);
    expect(r.ok).toBe(false);
    expect(r.waitedMs).toBe(policy.lockStaleSec * 1000);
    expect((r as { why: string }).why).toMatch(new RegExp(`^lock-stuck: ledger lock held by ${process.pid} .*s old$`));
    expect(logs.at(-1)).toContain('reason=lock-stuck');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the readiness probe reports the lock of a host, and the sweep counts the stale ones', () => {
  const home = mkdtempSync(join(tmpdir(), 'tsc-home-'));
  try {
    const dir = join(home, '.cache/elanous-tsc-slots'), lock = join(dir, 'ledger.lock');
    const read = () => parseProbe(spawnSync('sh', ['-c', resourceProbes.find(p => p.includes('tsc_lock='))!], { env: { PATH: process.env.PATH, HOME: home }, encoding: 'utf8' }).stdout).tsc_lock!;
    mkdirSync(dir, { recursive: true });
    const free = read();
    writeFileSync(lock, '4242 boot:1'); utimesSync(lock, new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
    const held = read();
    writeFileSync(lock, '');
    expect(free).toBe('none');
    expect(held).toMatch(/^360\d 4242 boot:1$/);
    expect(read()).toMatch(/^\d$/);
    const host = (host: string, tscLock?: string) => ({ host, kind: 'permanent', measuredAt: '', outcome: 'ready', failed: [], checks: [], why: '', tscLock }) as HostSweepResult;
    expect(countTscLocks([host('a', free), host('b', '3600 4242 boot:1'), host('c', '2 7'), host('d')], 30)).toEqual({ read: 3, stale: ['b (3600s, holder 4242 boot:1)'] });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('independent processes serialize admission against one real ledger, starting from a dead lock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsc-contend-'));
  try {
    const worker = join(dir, 'worker.ts');
    const events = join(dir, 'events');
    writeFileSync(join(dir, 'ledger.lock'), '999999999');
    const live = new URL('./live.ts', import.meta.url).href;
    const index = new URL('./index.ts', import.meta.url).href;
    writeFileSync(worker, `import { appendFileSync } from 'node:fs';
import { fileSlotPorts, loadTscRadiusPolicy } from ${JSON.stringify(live)};
import { acquireSlot, releaseSlot } from ${JSON.stringify(index)};
const p = { ...loadTscRadiusPolicy().slots, dir: process.argv[2], memReserveGb: 1, pollSec: 0.01, waitSec: 10 };
const ports = fileSlotPorts(p, () => {}, true);
ports.memory = () => ({ totalGb: 128, availableGb: 128 });
ports.cores = () => 8;
const got = acquireSlot('land-full', { pid: process.pid, owner: String(process.pid), gb: 1 }, ports, p);
if (!got.ok) process.exit(75);
appendFileSync(process.argv[3], 'start ' + process.pid + '\\n');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
appendFileSync(process.argv[3], 'end ' + process.pid + '\\n');
releaseSlot(got.entry, ports, p);
`);
    const children = Array.from({ length: 8 }, () => spawn(process.execPath, [worker, dir, events], { stdio: 'ignore' }));
    expect(await Promise.all(children.map(wait))).toEqual(Array(8).fill(0));
    const lines = readFileSync(events, 'utf8').trim().split('\n');
    expect(lines.length).toBe(16);
    let active = 0;
    for (const line of lines) {
      active += line.startsWith('start ') ? 1 : -1;
      expect(active).toBeGreaterThanOrEqual(0);
      expect(active).toBeLessThanOrEqual(1);
    }
    expect(active).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'))).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 20000);

test('workers killed inside the lock never stop the others or let two in', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsc-crash-'));
  try {
    const worker = join(dir, 'worker.ts'), events = join(dir, 'events');
    writeFileSync(worker, `import { appendFileSync } from 'node:fs';
import { fileSlotPorts, loadTscRadiusPolicy } from ${JSON.stringify(new URL('./live.ts', import.meta.url).href)};
const ports = fileSlotPorts({ ...loadTscRadiusPolicy().slots, dir: process.argv[2] }, () => {}, true);
const nap = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
for (const end = Date.now() + 20000; !ports.lock(); nap(3)) if (Date.now() > end) process.exit(75);
appendFileSync(process.argv[3], 'in ' + process.pid + '\\n'); nap(20);
if (process.argv[4] === 'die') { appendFileSync(process.argv[3], 'out ' + process.pid + '\\n'); process.kill(process.pid, 'SIGKILL'); nap(1000); }
appendFileSync(process.argv[3], 'out ' + process.pid + '\\n'); ports.unlock();
`);
    const run = (how: string) => wait(spawn(process.execPath, [worker, dir, events, how], { stdio: 'ignore' }));
    const codes = await Promise.all(Array.from({ length: 12 }, (_, i) => run(i % 2 ? 'die' : 'live')));
    expect(codes.filter((_, i) => i % 2 === 0)).toEqual(Array(6).fill(0));
    const lines = readFileSync(events, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(24);
    for (let i = 0; i < 24; i += 2) expect([lines[i], lines[i + 1]]).toEqual([`in ${lines[i]!.slice(3)}`, `out ${lines[i]!.slice(3)}`]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 40000);

test('SIGKILL of launcher cannot free the slot while its compiler survives', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsc-orphan-'));
  const ready = join(dir, 'ready');
  const worker = join(dir, 'launcher.ts');
  const index = join(import.meta.dir, 'index.ts');
  const live = join(import.meta.dir, 'live.ts');
  writeFileSync(worker, `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    import { acquireSlot } from ${JSON.stringify(index)};
    import { fileSlotPorts, loadTscRadiusPolicy } from ${JSON.stringify(live)};
    const policy = { ...loadTscRadiusPolicy().slots, dir: ${JSON.stringify(dir)}, memReserveGb: 1 };
    const ports = { ...fileSlotPorts(policy, () => {}, true), memory: () => ({ totalGb: 11, availableGb: 11 }) };
    const slot = acquireSlot('gate-full', { pid: process.pid, owner: 'orphan-test', gb: 10 }, ports, policy, 0);
    if (!slot.ok) process.exit(2);
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' });
    writeFileSync(${JSON.stringify(ready)}, String(child.pid));
    setInterval(() => {}, 1000);
  `);
  const parent = spawn(process.execPath, [worker], { stdio: 'ignore' });
  let childPid = 0;
  try {
    const until = Date.now() + 10000;
    while (!existsSync(ready) && Date.now() < until && parent.exitCode === null) await Bun.sleep(20);
    expect(existsSync(ready)).toBe(true);
    childPid = Number(readFileSync(ready, 'utf8'));
    expect(childPid).toBeGreaterThan(0);
    const exited = wait(parent);
    parent.kill('SIGKILL');
    await exited;
    expect(() => process.kill(childPid, 0)).not.toThrow();
    const policy = { ...loadTscRadiusPolicy().slots, dir, memReserveGb: 1 };
    const ports = { ...fileSlotPorts(policy, () => {}, true), memory: () => ({ totalGb: 11, availableGb: 11 }) };
    const result = acquireSlot('gate-full', { pid: process.pid, owner: 'contender', gb: 10 }, ports, policy, 0);
    expect(result.ok).toBe(false);
    expect(ports.read()).toHaveLength(1);
    process.kill(childPid, 'SIGKILL');
    childPid = 0;
    // Even once the descendant has been killed, its complete process tree is not provably gone.
    expect(acquireSlot('gate-full', { pid: process.pid, owner: 'contender', gb: 10 }, ports, policy, 0).ok).toBe(false);
    // Recovery must be serialized and performed only after an operator verifies no descendants survive.
    expect(ports.lock()).toBe(true);
    try { ports.write([]); } finally { ports.unlock(); }
    expect(acquireSlot('gate-full', { pid: process.pid, owner: 'contender', gb: 10 }, ports, policy, 0).ok).toBe(true);
  } finally {
    try { parent.kill('SIGKILL'); } catch {}
    if (childPid) try { process.kill(childPid, 'SIGKILL'); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);
