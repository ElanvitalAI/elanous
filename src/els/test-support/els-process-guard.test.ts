// ELS-TEST-PTY-LEAK-FU regression: a fixture that deliberately leaks a real holder (and a server child) makes the guard fail,
// listing the PIDs; reaping then brings them down. Expected strings are literals, not built from the guard's own code.
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { holderMetaPath, holdersDir, saveHolderMeta, spawnHolderDetached } from '../holder.js';
import { assertNoElsLeaks, guardElsProcesses, liveElsProcesses, liveStateRootHolders, reapElsProcesses, reapStateRootHolders, trackElsServer } from './els-process-guard.js';

guardElsProcesses();   // earlier files' leftovers (same bun test process) are the exit hook's, not this test's

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-pg-'));
afterAll(async () => { await reapElsProcesses(); rmSync(root, { recursive: true, force: true }); });

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('a leaked holder and a leaked server child fail the guard by PID; reaping brings both down', async () => {
  expect(liveElsProcesses()).toEqual([]);
  expect(() => assertNoElsLeaks()).not.toThrow();
  const paneId = 'p-leak';
  const { pid: holderPid } = spawnHolderDetached({ stateRoot: root, paneId, cwd: root, title: 'leak', command: ['/bin/cat'], env: {} });
  const server = Bun.spawn(['/bin/sleep', '60'], { stdio: ['ignore', 'ignore', 'ignore'] });
  trackElsServer(server);
  const stop = Date.now() + 20_000;
  while (!existsSync(holderMetaPath(root, paneId)) && Date.now() < stop) await Bun.sleep(50);   // holder fully up (PTY child spawned)
  expect(existsSync(holderMetaPath(root, paneId))).toBe(true);

  expect(liveElsProcesses()).toEqual([{ pid: holderPid, kind: 'holder' }, { pid: server.pid, kind: 'server' }]);
  expect(() => assertNoElsLeaks()).toThrow(`els test leak: 2 process(es) still alive — holder pid ${holderPid}, server pid ${server.pid}`);

  const reaped = await reapElsProcesses();
  expect(reaped.map((row) => row.pid)).toEqual([holderPid, server.pid]);
  await server.exited;
  expect(alive(holderPid)).toBe(false);
  expect(existsSync(holderMetaPath(root, paneId))).toBe(false);   // SIGTERM path: the holder removed its own meta (and killed its pane)
  expect(liveElsProcesses()).toEqual([]);
  expect(() => assertNoElsLeaks()).not.toThrow();
}, 60_000);

function spawnDetachedMetaHolder(stateRoot: string, paneId: string, ignoreTerm = false): number {
  mkdirSync(holdersDir(stateRoot), { recursive: true });
  const script = join(stateRoot, `${paneId}-holder.ts`);
  writeFileSync(
    script,
    ignoreTerm
      ? "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\n"
      : "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000);\n",
  );
  const proc = Bun.spawn([process.execPath, script], { detached: true, stdio: ['ignore', 'ignore', 'ignore'] });
  proc.unref();
  saveHolderMeta(holderMetaPath(stateRoot, paneId), {
    paneId, ptyId: `h:${paneId}`, pid: proc.pid, holderPid: proc.pid,
    cwd: stateRoot, command: ['cat'], title: paneId,
    socketPath: join(holdersDir(stateRoot), `${paneId}.sock`),
    startedAt: Date.now(), cols: 80, rows: 24,
  });
  return proc.pid;
}

test('probe helper teardown reaps detached holders, escalates SIGKILL, and handles repeated/empty edges', async () => {
  const probeRoot = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-probe-teardown-'));
  try {
    expect(await reapStateRootHolders(probeRoot)).toEqual([]);
    const cleanPid = spawnDetachedMetaHolder(probeRoot, 'probe-clean', false);
    const stubbornPid = spawnDetachedMetaHolder(probeRoot, 'probe-stubborn', true);
    writeFileSync(join(holdersDir(probeRoot), 'corrupt.json'), '{not-json');
    writeFileSync(join(holdersDir(probeRoot), 'probe-clean.snap.json'), '{"version":1}');

    expect(liveStateRootHolders(probeRoot).sort((a, b) => a - b)).toEqual([cleanPid, stubbornPid].sort((a, b) => a - b));
    const [first, second] = await Promise.all([
      reapStateRootHolders(probeRoot, 250),
      reapStateRootHolders(probeRoot, 250),
    ]);
    expect(first.length + second.length).toBeGreaterThanOrEqual(2);
    expect(alive(cleanPid)).toBe(false);
    expect(alive(stubbornPid)).toBe(false);
    expect(liveStateRootHolders(probeRoot)).toEqual([]);
    expect(await reapStateRootHolders(probeRoot, 100)).toEqual([]);
  } finally {
    await reapStateRootHolders(probeRoot, 100);
    rmSync(probeRoot, { recursive: true, force: true });
  }
});

test('scratch-root helper teardown leaves no live holders across multiple roots even on mid-test failure', async () => {
  const roots = [
    mkdtempSync(join(SOCKET_SAFE_TMP, 'els-scratch-a-')),
    mkdtempSync(join(SOCKET_SAFE_TMP, 'els-scratch-b-')),
  ];
  const pids: number[] = [];
  try {
    pids.push(spawnDetachedMetaHolder(roots[0]!, 'pane-a1'));
    pids.push(spawnDetachedMetaHolder(roots[1]!, 'pane-b1'));
    expect(pids.every(alive)).toBe(true);
    expect(() => { throw new Error('synthetic mid-test failure'); }).toThrow('synthetic mid-test failure');
  } finally {
    for (const dir of roots) {
      await reapStateRootHolders(dir);
      rmSync(dir, { recursive: true, force: true });
    }
  }
  expect(pids.some(alive)).toBe(false);
});
