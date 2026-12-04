import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileSlotPorts, loadTscRadiusPolicy } from './live.js';
import { acquireSlot } from './index.js';

const wait = (child: ReturnType<typeof spawn>) => new Promise<number | null>((resolve, reject) => {
  child.on('error', reject); child.on('exit', resolve);
});

test('live and dead old locks are not automatically broken', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsc-lock-'));
  try {
    const policy = { ...loadTscRadiusPolicy().slots, dir, lockStaleSec: 0.01 };
    const lock = join(dir, 'ledger.lock');
    writeFileSync(lock, String(process.pid));
    utimesSync(lock, new Date(0), new Date(0));
    const ports = fileSlotPorts(policy, () => {}, true);
    expect(ports.lock()).toBe(false);
    expect(readFileSync(lock, 'utf8')).toBe(String(process.pid));
    writeFileSync(lock, '999999999');
    utimesSync(lock, new Date(0), new Date(0));
    expect(ports.lock()).toBe(false);
    expect(readFileSync(lock, 'utf8')).toBe('999999999');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('independent processes serialize admission against one real ledger', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsc-contend-'));
  try {
    const worker = join(dir, 'worker.ts');
    const events = join(dir, 'events');
    const live = new URL('./live.ts', import.meta.url).href;
    const index = new URL('./index.ts', import.meta.url).href;
    writeFileSync(worker, `import { appendFileSync } from 'node:fs';
import { fileSlotPorts, loadTscRadiusPolicy } from ${JSON.stringify(live)};
import { acquireSlot, releaseSlot } from ${JSON.stringify(index)};
const p = { ...loadTscRadiusPolicy().slots, dir: process.argv[2], memReserveGb: 1, pollSec: 0.01, waitSec: 10 };
const ports = fileSlotPorts(p, () => {}, true);
ports.memory = () => ({ totalGb: 2, availableGb: 2 });
const got = acquireSlot('land-full', { pid: process.pid, owner: String(process.pid), gb: 1 }, ports, p);
if (!got.ok) process.exit(75);
appendFileSync(process.argv[3], 'start ' + process.pid + '\\n');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
appendFileSync(process.argv[3], 'end ' + process.pid + '\\n');
releaseSlot(got.entry, ports, p);
`);
    const children = Array.from({ length: 4 }, () => spawn(process.execPath, [worker, dir, events], { stdio: 'ignore' }));
    expect(await Promise.all(children.map(wait))).toEqual([0, 0, 0, 0]);
    const lines = readFileSync(events, 'utf8').trim().split('\n');
    expect(lines.length).toBe(8);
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
