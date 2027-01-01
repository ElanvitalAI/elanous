import { expect, test } from 'bun:test';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { dlopen, FFIType } from 'bun:ffi';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { officePlacesWorld, officePolicy, runOffice, type OfficeDeps } from './win-office.js';
import { inspectPlaces, requestPlace, settlePlace } from './clone-places.js';

test('office admits three when running clones consume their reserved memory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'places-consumed-'));
  const running = new Set<string>();
  const deps: OfficeDeps = {
    root, base: 'base', baseSnapshot: 'snapshot', policy: officePolicy(),
    lock: () => ({ unlock() {} }), freeGb: () => 20 - running.size * 4, diskFreePct: () => 100,
    places: { path: join(root, 'places.json'), usedMb: vm => running.has(vm) ? 4096 : 0 },
    run: args => ({ status: 0, stdout: `${args[1]} ${running.has(args[1]!) ? 'running' : 'stopped'}` }),
    prepare: async () => {}, register: () => {},
  };
  const world = officePlacesWorld(deps);
  const book = join(root, 'places.json');
  try {
    for (let i = 1; i <= 3; i++) {
      const vm = `pc-${i}`;
      const request = { id: vm, vm, mb: 4096, owner: process.pid, since: 1, until: 100 };
      const result = await requestPlace(book, request, 8192, world);
      expect(result.admitted, `expected start ${i} with ${20 - running.size * 4} GiB free; observed ${JSON.stringify(result)}`).toBe(true);
      running.add(vm);
      await settlePlace(book, vm, true, world);
    }
    expect(running.size).toBe(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('three members reserve before starting as free memory decreases and release the office lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-batch-'));
  const book = join(root, 'places.json');
  const vms = new Map<string, string>();
  const running = new Set<string>();
  const claimsAtStart: number[] = [];
  let next = 0, locked = false, unlocks = 0;
  const base = '22222222-2222-4222-8222-222222222222';
  const run: OfficeDeps['run'] = args => {
    const [op, target] = args;
    if (op === 'list' && args[1] === '-i' && args[2] === '-j') return { status: 0, stdout: JSON.stringify([{ 'Miscellaneous Sharing': { 'Shared clipboard mode': 'off' }, 'Startup and Shutdown': { 'Startup view': 'headless' } }]) };
    if (op === 'list' && args.includes('-a')) return { status: 0, stdout: JSON.stringify([...vms].map(([name, uuid]) => ({ name, uuid }))) };
    if (op === 'list') return { status: 0, stdout: `ID: {${args[2] === 'base' ? base : vms.get(args[2]!)}}` };
    if (op === 'snapshot-list') return { status: 0, stdout: '{"snap":{"name":"base-snapshot"}}' };
    if (op === 'clone') { vms.set(args[3]!, `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`); }
    if (op === 'status') return { status: 0, stdout: `${target} ${running.has(target!) ? 'running' : 'stopped'}` };
    if (op === 'start') { claimsAtStart.push(JSON.parse(readFileSync(book, 'utf8')).claims.length); running.add(target!); }
    if (op === 'stop') running.delete(target!);
    if (op === 'delete') for (const [name, uuid] of vms) if (uuid === target) vms.delete(name);
    return { status: 0, stdout: '' };
  };
  // source: #63934 — reproduce a 20 GiB host with 4 GiB VMs and 8 GiB kept free.
  const deps: OfficeDeps = { root, base: 'base', baseSnapshot: 'base-snapshot', run, policy: officePolicy(),
    lock: () => { if (locked) throw Error('vm-busy'); locked = true; return { unlock() { locked = false; unlocks++; } }; },
    freeGb: () => 20 - running.size * 4, diskFreePct: () => 100, places: { path: book }, prepare: async () => {}, register: () => {} };
  const lib = dlopen(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6', { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } });
  const fd = openSync(`${book}.lock`, 'a+');
  lib.symbols.flock(fd, 2);
  try {
    const up = runOffice('up', 'local', 3, deps);
    // source: #63934 — allow all admissions to encounter the held book lock before it is released.
    await new Promise(resolve => setTimeout(resolve, 50));
    lib.symbols.flock(fd, 8);
    const result = await up;
    expect(result.readyCount).toBe(3);
    expect(claimsAtStart).toEqual([3, 3, 3]);
    expect(unlocks).toBe(1);
    expect(locked).toBe(false);
    const down = await runOffice('down', 'local', undefined, deps);
    expect(down.members.every(member => member.phase === 'retired')).toBe(true);
    expect(unlocks).toBe(2);
    expect(running.size).toBe(0);
  } finally { lib.symbols.flock(fd, 8); closeSync(fd); lib.close(); rmSync(root, { recursive: true, force: true }); }
});

test('an office that cannot reserve every member releases its lock and queued places', async () => {
  const root = mkdtempSync(join(tmpdir(), 'office-shortage-'));
  const book = join(root, 'places.json');
  const vms = new Map<string, string>();
  let next = 0, starts = 0, locked = false;
  const run: OfficeDeps['run'] = args => {
    const [op, target] = args;
    if (op === 'list' && args[1] === '-i' && args[2] === '-j') return { status: 0, stdout: JSON.stringify([{ 'Miscellaneous Sharing': { 'Shared clipboard mode': 'off' }, 'Startup and Shutdown': { 'Startup view': 'headless' } }]) };
    if (op === 'list' && args.includes('-a')) return { status: 0, stdout: JSON.stringify([...vms].map(([name, uuid]) => ({ name, uuid }))) };
    if (op === 'list') return { status: 0, stdout: `ID: {${args[2] === 'base' ? '22222222-2222-4222-8222-222222222222' : vms.get(args[2]!)}}` };
    if (op === 'snapshot-list') return { status: 0, stdout: '{"snap":{"name":"base-snapshot"}}' };
    if (op === 'clone') vms.set(args[3]!, `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`);
    if (op === 'status') return { status: 0, stdout: `${target} stopped` };
    if (op === 'start') starts++;
    if (op === 'delete') for (const [name, uuid] of vms) if (uuid === target) vms.delete(name);
    return { status: 0, stdout: '' };
  };
  // source: #63934 — exercise an admission deadline without waiting for the production policy timeout.
  const policy = { ...officePolicy(), timeout_ms: 60 };
  const deps: OfficeDeps = { root, base: 'base', baseSnapshot: 'base-snapshot', run, policy,
    lock: () => { if (locked) throw Error('vm-busy'); locked = true; return { unlock() { locked = false; } }; },
    freeGb: () => 12, diskFreePct: () => 100, places: { path: book }, prepare: async () => {}, register: () => {} };
  try {
    await expect(runOffice('up', 'local', 3, deps)).rejects.toThrow('Timed out waiting for clone memory');
    expect(starts).toBe(0);
    expect(locked).toBe(false);
    expect((await inspectPlaces(book)).waiting).toEqual([]);
    expect((await inspectPlaces(book)).claims).toEqual([]);
    const down = await runOffice('down', 'local', undefined, deps);
    expect(down.members.every(member => member.phase === 'retired')).toBe(true);
    expect(locked).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('five simultaneous office requests do not start more than three copies', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-places-'));
  const policy = { ...officePolicy(), min_members: 1, max_members: 5 };
  const vms = new Map<string, string>();
  const starts: string[] = [];
  const running = new Set<string>();
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const base = '22222222-2222-4222-8222-222222222222';
  let next = 0;
  const run: OfficeDeps['run'] = args => {
    const [op, target] = args;
    if (op === 'list' && args[1] === '-i' && args[2] === '-j') return { status: 0, stdout: JSON.stringify([{ 'Miscellaneous Sharing': { 'Shared clipboard mode': 'off' }, 'Startup and Shutdown': { 'Startup view': 'headless' } }]) };
    if (op === 'list' && args.includes('-a')) return { status: 0, stdout: JSON.stringify([...vms].map(([name, uuid]) => ({ name, uuid }))) };
    if (op === 'list') return { status: 0, stdout: `ID: {${target === '-i' && args[2] === 'base' ? base : vms.get(args[2]!)}}` };
    if (op === 'snapshot-list') return { status: 0, stdout: '{"snap":{"name":"base-snapshot"}}' };
    if (op === 'clone') { vms.set(args[3]!, `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`); return { status: 0, stdout: '' }; }
    if (op === 'status') return { status: 0, stdout: `${target} ${running.has(target!) ? 'running' : 'stopped'}` };
    if (op === 'start') { starts.push(target!); running.add(target!); }
    return { status: 0, stdout: '' };
  };
  const work = Array.from({ length: 5 }, (_, i) => {
    const deps: OfficeDeps = { root: join(root, String(i)), base: 'base', baseSnapshot: 'base-snapshot', run, policy,
      lock: () => ({ unlock() {} }), freeGb: () => 20, diskFreePct: () => 100, places: { path: join(root, 'places.json'), wait: () => new Promise(resolve => setTimeout(resolve, 5)) }, prepare: () => hold, register: () => {} };
    return runOffice('up', 'local', 1, deps);
  });
  const waitFor = async (count: number) => {
    const until = Date.now() + 2000;
    while (starts.length < count && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 5));
    expect(starts.length, `expected ${count} starts, observed ${starts.length}: ${starts.join(', ')}`).toBe(count);
  };
  try {
    await waitFor(3);
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(starts.length, `expected 3 starts before any PC ends, observed ${starts.length}: ${starts.join(', ')}`).toBe(3);
    running.delete(starts[0]!);
    await waitFor(4);
    running.delete(starts[1]!);
    await waitFor(5);
  } finally {
    release();
    await Promise.allSettled(work);
    rmSync(root, { recursive: true, force: true });
  }
});
