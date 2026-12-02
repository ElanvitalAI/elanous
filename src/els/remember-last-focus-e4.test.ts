// ELS-REMEMBER-LAST-FOCUS-E4 — a real els server child process, a temp state dir, two spaces,
// focus the second pane, restart that child, and the list reports that second focus.
// The live launchctl server and its state dir are never touched. Expected values are literals.
// Harness reused from src/els/restart-survive.test.ts (temp state + requestEls + attachEls + process guard)
// and src/els/orphan-serve-reap.test.ts (a child process that imports startElsServer).

import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachEls } from './attach-client.js';
import { requestEls } from './client.js';
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV } from './server-auth.js';
import { elsSocketPath } from './server.js';
import { guardElsProcesses, reapElsProcesses, trackElsServer } from './test-support/els-process-guard.js';

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();

guardElsProcesses();
const cleanups: (() => Promise<void> | void)[] = [];
const envAtStart = { owner: process.env[AUTH_OWNER_TOKEN_ENV], pane: process.env[AUTH_PANE_TOKEN_ENV] };
afterEach(async () => {
  const pending = [...cleanups];
  cleanups.length = 0;
  for (const cleanup of pending.reverse()) await cleanup();
  await reapElsProcesses();
  if (envAtStart.owner === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV]; else process.env[AUTH_OWNER_TOKEN_ENV] = envAtStart.owner;
  if (envAtStart.pane === undefined) delete process.env[AUTH_PANE_TOKEN_ENV]; else process.env[AUTH_PANE_TOKEN_ENV] = envAtStart.pane;
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const LIT_WAIT_MS = 15_000;
const LIT_POLL_MS = 20;
const LIT_TEST_MS = 90_000;
const until = async (check: () => Promise<boolean> | boolean, ms: number = LIT_WAIT_MS): Promise<void> => {
  const stop = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > stop) throw new Error('timed out waiting');
    await sleep(LIT_POLL_MS);
  }
};

type Listed = {
  workspaces: { id: string; name: string }[];
  panes: { pane: string; workspace: string; tab: string }[];
  lastFocus?: { workspaceId: string; tabId?: string; paneId?: string };
};

type Child = ReturnType<typeof Bun.spawn>;

function spawnServer(root: string, script: string): Child {
  const child = Bun.spawn([process.execPath, script], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: root,
      TMPDIR: SOCKET_SAFE_TMP,
      ELANOUS_SKIP_LOGIN_ENV: '1',
    },
  });
  trackElsServer(child);
  return child;
}

async function stopPid(child: Child): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null) return;
  try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
  const stop = Date.now() + 5_000;
  while (child.exitCode === null && Date.now() < stop) await sleep(LIT_POLL_MS);
  if (child.exitCode === null) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    await child.exited;
  }
}

test('ELS-REMEMBER-LAST-FOCUS-E4: 재기동 후 두 번째 스페이스와 pane의 마지막 포커스를 복원한다', async () => {
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-focus-e4-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const socket = elsSocketPath(root);
  const readyFile = join(root, 'ready');
  const script = join(root, 'serve.ts');
  writeFileSync(script, `import { writeFileSync } from 'node:fs';
import { startElsServer } from ${JSON.stringify(join(import.meta.dir, 'server.ts'))};
const started = await startElsServer({ stateRoot: ${JSON.stringify(root)}, stall: false, mailWake: false });
if ('exitCode' in started) { console.error(started.message); process.exit(1); }
writeFileSync(${JSON.stringify(readyFile)}, String(process.pid));
const stop = () => { void started.close().then(() => process.exit(0)); };
process.on('SIGTERM', stop);
await new Promise(() => {});
`);

  const first = spawnServer(root, script);
  cleanups.push(() => stopPid(first));
  await until(() => {
    try { return Bun.file(readyFile).size > 0; } catch { return false; }
  });
  const firstPid = Number(await Bun.file(readyFile).text());
  expect(firstPid).toBe(first.pid);
  expect(firstPid).not.toBe(process.pid);

  const ownerToken = readFileSync(join(root, 'els', 'owner-token'), 'utf8').trim();
  expect(ownerToken.length).toBeGreaterThan(0);
  process.env[AUTH_OWNER_TOKEN_ENV] = ownerToken;
  const seated = await requestEls(socket, { op: 'seat-set', seat: 'OP' }, 10_000, ownerToken);
  expect(seated).toMatchObject({ exitCode: 0, message: 'els seat: OP registered' });

  const madeA = await requestEls(socket, { op: 'new', ws: 'space-one', cwd: root, command: ['/bin/sh'], title: 'pane-one' });
  expect(madeA.exitCode).toBe(0);
  const paneA = (JSON.parse(madeA.message) as { pane: string }).pane;
  const madeB = await requestEls(socket, { op: 'new', ws: 'space-two', cwd: root, command: ['/bin/sh'], title: 'pane-two' });
  expect(madeB.exitCode).toBe(0);
  const paneB = (JSON.parse(madeB.message) as { pane: string }).pane;
  expect(paneA).not.toBe(paneB);

  const before = JSON.parse((await requestEls(socket, { op: 'ls' })).message) as Listed;
  const spaceA = before.workspaces.find((row) => row.name === 'space-one');
  const spaceB = before.workspaces.find((row) => row.name === 'space-two');
  const rowA = before.panes.find((row) => row.pane === paneA);
  const rowB = before.panes.find((row) => row.pane === paneB);
  expect(spaceA).toBeDefined();
  expect(spaceB).toBeDefined();
  expect(rowA?.workspace).toBe('space-one');
  expect(rowB?.workspace).toBe('space-two');
  expect(before.workspaces).toHaveLength(2);

  const attached = attachEls(socket, paneB, { cols: 80, rows: 24 }, {
    onFrame: () => {},
    onEnd: () => {},
    onFocus: () => {},
  });
  cleanups.push(() => attached.detach());
  await until(async () => {
    const listed = JSON.parse((await requestEls(socket, { op: 'ls' })).message) as Listed;
    return listed.lastFocus?.paneId === paneB;
  });

  const focused = JSON.parse((await requestEls(socket, { op: 'ls' })).message) as Listed;
  expect(focused.lastFocus).toEqual({ workspaceId: spaceB!.id, tabId: rowB!.tab, paneId: paneB });

  attached.detach();
  await stopPid(first);
  expect(first.exitCode).not.toBeNull();
  rmSync(readyFile, { force: true });

  const second = spawnServer(root, script);
  cleanups.push(() => stopPid(second));
  await until(() => {
    try { return Bun.file(readyFile).size > 0; } catch { return false; }
  });
  const secondPid = Number(await Bun.file(readyFile).text());
  expect(secondPid).toBe(second.pid);
  expect(secondPid).not.toBe(firstPid);

  const ownerTokenAgain = readFileSync(join(root, 'els', 'owner-token'), 'utf8').trim();
  expect(ownerTokenAgain).not.toBe(ownerToken);
  process.env[AUTH_OWNER_TOKEN_ENV] = ownerTokenAgain;
  const seatedAgain = await requestEls(socket, { op: 'seat-set', seat: 'OP' }, 10_000, ownerTokenAgain);
  expect(seatedAgain).toMatchObject({ exitCode: 0, message: 'els seat: OP registered' });

  const restored = JSON.parse((await requestEls(socket, { op: 'ls' })).message) as Listed;
  expect(restored.lastFocus).toEqual({ workspaceId: spaceB!.id, tabId: rowB!.tab, paneId: paneB });
  expect(restored.lastFocus?.workspaceId).not.toBe(spaceA!.id);
  expect(restored.lastFocus?.paneId).not.toBe(paneA);
  expect(restored.panes.find((row) => row.pane === paneB)?.workspace).toBe('space-two');

  await stopPid(second);
  expect(second.exitCode).not.toBeNull();
}, LIT_TEST_MS);
