import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardedWorkerRestart } from './worker-watch-kind.js';

test('concurrent restarts of the same seat enter the contract once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-restart-lease-'));
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  const now = new Date();
  const first = guardedWorkerRestart(root, 'hand-1', now, async () => { calls++; entered(); await blocked; });
  try {
    await started;
    await expect(guardedWorkerRestart(root, 'HAND-1', now, async () => { calls++; })).rejects.toThrow('already in progress');
    expect(calls).toBe(1);
  } finally {
    release();
    await first;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed restart retains the shared quiet-period lease', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-restart-fail-'));
  const now = new Date();
  try {
    await expect(guardedWorkerRestart(root, 'HAND-2', now, async () => { throw new Error('door failed'); })).rejects.toThrow('door failed');
    await expect(guardedWorkerRestart(root, 'HAND-2', now, async () => {})).rejects.toThrow('lease is held');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the same seat in independent state roots is not blocked locally', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-restart-roots-'));
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = guardedWorkerRestart(join(root, 'a'), 'hand-1', new Date(), async () => { entered(); await gate; });
  try {
    await started;
    let calls = 0;
    await guardedWorkerRestart(join(root, 'b'), 'HAND-1', new Date(), async () => { calls++; });
    expect(calls).toBe(1);
  } finally { release(); await first; rmSync(root, { recursive: true, force: true }); }
});

test('symlink aliases of a state root share the local guard', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-restart-alias-'));
  const alias = `${root}-alias`;
  symlinkSync(root, alias);
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const first = guardedWorkerRestart(root, 'HAND-1', new Date(), async () => { entered(); await gate; });
  try {
    await started;
    await expect(guardedWorkerRestart(alias, 'hand-1', new Date(), async () => {})).rejects.toThrow('already in progress');
  } finally { release(); await first; rmSync(alias, { force: true }); rmSync(root, { recursive: true, force: true }); }
});

test('a separate process holding the lease blocks another process at the restart boundary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-restart-cross-process-'));
  const ready = join(root, 'ready');
  const release = join(root, 'release');
  const modulePath = join(import.meta.dir, 'worker-watch-kind.ts');
  const source = `import { guardedWorkerRestart } from ${JSON.stringify(modulePath)};
    import { existsSync, writeFileSync } from 'node:fs';
    await guardedWorkerRestart(${JSON.stringify(root)}, 'HAND-1', new Date(), async () => {
      writeFileSync(${JSON.stringify(ready)}, 'ready');
      while (!existsSync(${JSON.stringify(release)})) await Bun.sleep(10);
    });`;
  const child = Bun.spawn([process.execPath, '-e', source], { stdout: 'ignore', stderr: 'pipe' });
  try {
    const deadline = Date.now() + 10_000;
    while (!existsSync(ready) && Date.now() < deadline && child.exitCode === null) await Bun.sleep(10);
    expect(existsSync(ready)).toBe(true);
    let called = false;
    await expect(guardedWorkerRestart(root, 'hand-1', new Date(), async () => { called = true; })).rejects.toThrow('lease is held');
    expect(called).toBe(false);
    // A future contender clock simulates expiry while the first process is still
    // inside its action. This documents that the lease is not fencing.
    await guardedWorkerRestart(root, 'hand-1', new Date(Date.now() + 301_000), async () => { called = true; });
    expect(called).toBe(true);
  } finally {
    writeFileSync(release, 'release');
    const exit = await child.exited;
    const stderr = await new Response(child.stderr).text();
    rmSync(root, { recursive: true, force: true });
    expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' });
  }
}, 15_000);
