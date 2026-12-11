// ORPHAN-SIM-PROCESS-GROUP scenes: a scene's detached children die with the scene · with a runner killed mid-scene
// (SIGKILL — no finally runs) · and a later runner reaps what a dead runner left.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { beginSceneChildren, reapSceneChildren, SCENE_CHILD_ROOT_ENV, spawnSceneChild } from './scene-children.js';

const MODULE = resolve(import.meta.dir, 'scene-children.ts');
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const groupAlive = (pgid: number): boolean => { try { process.kill(-pgid, 0); return true; } catch { return false; } };
const waitFor = async (check: () => boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await Bun.sleep(100); }
  return check();
};
let reg = '';
let prior: string | undefined;
beforeEach(() => { reg = mkdtempSync(join(tmpdir(), 'scene-children-')); prior = process.env[SCENE_CHILD_ROOT_ENV]; process.env[SCENE_CHILD_ROOT_ENV] = reg; });
afterEach(() => {
  reapSceneChildren();
  if (prior === undefined) delete process.env[SCENE_CHILD_ROOT_ENV]; else process.env[SCENE_CHILD_ROOT_ENV] = prior;
  rmSync(reg, { recursive: true, force: true });
});

test('scene end: every registered group dies — a TERM-ignoring child and its grandchild included', async () => {
  beginSceneChildren('scene-end');
  const pidFile = join(reg, 'grandchild.pid');
  const child = spawnSceneChild('/bin/sh', ['-c', `trap '' TERM; sleep 300 & echo $! > "$1"; while :; do sleep 1; done`, 'scene', pidFile], { stdio: 'ignore' });
  const pgid = child.pid!;
  await waitFor(() => groupAlive(pgid), 2_000);
  expect(await waitFor(() => existsSync(pidFile), 2_000)).toBe(true);
  const grandchild = Number(readFileSync(pidFile, 'utf8'));
  expect(Number.isInteger(grandchild) && grandchild !== 1 && grandchild !== 0 && alive(grandchild)).toBe(true);
  const reaped = reapSceneChildren();
  expect(reaped).toEqual([pgid]);
  expect(await waitFor(() => !groupAlive(pgid), 3_000)).toBe(true);
  expect(await waitFor(() => !alive(grandchild), 8_000)).toBe(true);
}, 15_000);

test('runner SIGKILLed mid-scene (no finally runs) → its leash reaps the scene children · 0 left', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scene-runner-'));
  const script = join(dir, 'runner.ts');
  const pidFile = join(dir, 'grandchild.pid');
  writeFileSync(script, [
    `import { beginSceneChildren, spawnSceneChild } from ${JSON.stringify(MODULE)};`,
    `beginSceneChildren('killed-mid-scene');`,
    `const c = spawnSceneChild('/bin/sh', ['-c', 'sleep 300 & echo $! > "$1"; while :; do sleep 1; done', 'scene', ${JSON.stringify(pidFile)}], { stdio: 'ignore' });`,
    `console.log(c.pid);`,
    `setTimeout(() => {}, 2 ** 30);`,
  ].join('\n'));
  const runner = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, [SCENE_CHILD_ROOT_ENV]: reg } });
  try {
    const pgid = await new Promise<number>((r) => runner.stdout!.once('data', (b: Buffer) => r(Number(String(b).trim()))));
    expect(Number.isInteger(pgid) && pgid !== 1 && pgid !== 0).toBe(true);
    expect(await waitFor(() => groupAlive(pgid), 2_000)).toBe(true);
    expect(await waitFor(() => existsSync(pidFile), 2_000)).toBe(true);
    const grandchild = Number(readFileSync(pidFile, 'utf8'));
    expect(Number.isInteger(grandchild) && grandchild !== 1 && grandchild !== 0 && alive(grandchild)).toBe(true);
    runner.kill('SIGKILL');
    expect(await waitFor(() => !groupAlive(pgid), 8_000)).toBe(true);
    expect(await waitFor(() => !alive(grandchild), 8_000)).toBe(true);
  } finally {
    try { runner.kill('SIGKILL'); } catch { /* gone */ }
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test('a later runner reaps groups a dead runner left registered (leash lost too) · live runners untouched', async () => {
  const orphan = spawn('/bin/sh', ['-c', 'while :; do sleep 1; done'], { detached: true, stdio: 'ignore' });
  const keep = spawn('/bin/sh', ['-c', 'while :; do sleep 1; done'], { detached: true, stdio: 'ignore' });
  try {
    const deadRunner = 999_999; // not a live pid
    mkdirSync(join(reg, String(deadRunner)), { recursive: true });
    writeFileSync(join(reg, String(deadRunner), String(orphan.pid)), '{}');
    mkdirSync(join(reg, String(process.ppid)), { recursive: true }); // a live runner's registration
    writeFileSync(join(reg, String(process.ppid), String(keep.pid)), '{}');
    const reaped = beginSceneChildren('next-scene');
    expect(reaped).toEqual([orphan.pid!]);
    expect(await waitFor(() => !alive(orphan.pid!), 3_000)).toBe(true);
    expect(alive(keep.pid!)).toBe(true);
  } finally {
    try { process.kill(-orphan.pid!, 'SIGKILL'); } catch { /* gone */ }
    try { process.kill(-keep.pid!, 'SIGKILL'); } catch { /* gone */ }
  }
}, 15_000);
