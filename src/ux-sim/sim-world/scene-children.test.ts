// ORPHAN-SIM-PROCESS-GROUP scenes: a scene's detached children die with the scene · with a runner killed mid-scene
// (SIGKILL — no finally runs) · and a later runner reaps what a dead runner left.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from './kernel.js';
import { beginSceneChildren, programsWithStateIn, reapSceneChildren, SCENE_CHILD_ROOT_ENV, spawnSceneChild } from './scene-children.js';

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

test('SCENE-END-ENDS-ITS-PROGRAMS: what a scene started and forgot is ended with it, also when it fails or ignores TERM · a neighbour stays', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scene-forgets-')), run = join(dir, 'run');
  const neighbour = spawn('/bin/sleep', ['60'], { detached: true, stdio: 'ignore', env: { ...process.env, ELANOUS_STATE_DIR: join(run, '.universe', 'FORGETS-2') } });
  try {
    mkdirSync(join(dir, 'packs', 'supervisors'), { recursive: true });
    writeFileSync(join(dir, 'packs', 'supervisors', 'forgets.yaml'), 'schema: 1\nworld: supervisors\nscenarios:\n  - id: FORGETS\n    module: src/ux-sim/sim-world/forgets.ts\n');
    mkdirSync(join(dir, 'src', 'ux-sim', 'sim-world'), { recursive: true });
    writeFileSync(join(dir, 'src', 'ux-sim', 'sim-world', 'forgets.ts'), `
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
export const simWorldScenarios = [{ id: 'FORGETS', title: 'forgets', async run(ctx) {
  const state = ctx.universeRoot + '/deep/state', ready = ctx.universeRoot + '/ready';
  spawn('/bin/sh', ['-c', 'trap "" TERM; echo > "$1"; while :; do sleep 1; done', 'sh', ready], { detached: true, stdio: 'ignore', env: { ...process.env, ELANOUS_STATE_DIR: state } }).unref();
  while (!existsSync(ready)) await Bun.sleep(20);
  return { ok: false, diff: 'red on purpose' };
} }];`);
    writeFileSync(join(dir, 'expect.json'), '{"schema":1,"entries":{}}');
    const { rows } = await runSimWorldPackInProcess({ world: 'supervisors', seed: 1, engine: 'graph', only: 'FORGETS', runDir: run,
      packRoot: dir, sourceRoot: dir, expectFile: join(dir, 'expect.json'), expectBaseFile: null });
    expect(rows.map(r => r.diffFirstLine)).toEqual(['red on purpose']);
    expect(existsSync(join(run, '.universe', 'FORGETS', 'ready'))).toBe(true);
    expect(programsWithStateIn(join(run, '.universe', 'FORGETS'))).toEqual([]);
    expect(readFileSync(join(rows[0]!.dir, 'events.jsonl'), 'utf8')).toContain('kernel.scene-programs-ended');
    expect(alive(neighbour.pid!)).toBe(true);
  } finally {
    for (const pid of programsWithStateIn(run)) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
