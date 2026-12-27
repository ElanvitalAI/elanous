// ELS-TEST-HOLDER-CLEANUP — a real, separate test process that leaves a pane holder behind (passes, fails, is killed at its time limit)
// has none left a moment later, and the holder of another run keeps living.
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prodInstanceRoot } from '../instance/resolve.js';
import { holderMetaPath, spawnHolderDetached } from './holder.js';
import { ELS_TEST_OWNER_ENV, endWithTestOwner } from './test-holder-cleanup.js';
import { guardElsProcesses, reapElsProcesses } from './test-support/els-process-guard.js';

guardElsProcesses();
const FIXTURE = './src/els/test-support/holder-leak.fixture.ts';
const REPO = join(import.meta.dir, '..', '..');
const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const dirs: string[] = [];
const temp = () => { const dir = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-hc-')); dirs.push(dir); return dir; };
afterAll(async () => { await reapElsProcesses(); for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (done: () => boolean, ms: number): Promise<boolean> => {
  for (const stop = Date.now() + ms; Date.now() < stop && !done();) await Bun.sleep(50);
  return done();
};

for (const mode of ['pass', 'fail', 'hang'] as const) test(`a test run that ends with ${mode} leaves no holder and no server`, async () => {
  const other = temp(), state = temp();
  const { pid: othersHolder } = spawnHolderDetached({ stateRoot: other, paneId: 'p-other', cwd: other, title: 'other', command: ['/bin/cat'], env: {} });
  expect(await until(() => existsSync(holderMetaPath(other, 'p-other')), 20_000)).toBe(true);

  const env: Record<string, string | undefined> = { ...process.env, HOLDER_LEAK_STATE: state, HOLDER_LEAK_MODE: mode };
  const run = Bun.spawn([process.execPath, 'test', FIXTURE], { cwd: REPO, env, stdio: ['ignore', 'ignore', 'pipe'] });
  const said = new Response(run.stderr).text();
  const file = join(state, 'left.json');
  await until(() => existsSync(file) || run.exitCode !== null, 90_000);
  expect(existsSync(file), run.exitCode === null ? 'no pane in time' : await said).toBe(true);
  const left = JSON.parse(readFileSync(file, 'utf8')) as Record<'holder' | 'program' | 'server', number>;
  if (mode === 'hang') { expect(Object.values(left).map(alive)).toEqual([true, true, true]); run.kill('SIGKILL'); }
  const code = await run.exited;
  if (mode === 'pass') expect(code, await said).toBe(0); else expect(code).not.toBe(0);

  expect(await until(() => !Object.values(left).some(alive), 15_000)).toBe(true);
  expect(alive(othersHolder)).toBe(true);
  await reapElsProcesses();
}, 180_000);

test('no owner, or the operating universe: nothing is watched', () => {
  const before = process.env[ELS_TEST_OWNER_ENV];
  expect(Number(before)).toBe(process.pid);
  try {
    expect(endWithTestOwner(prodInstanceRoot(), () => {})).toBe(false);
    delete process.env[ELS_TEST_OWNER_ENV];
    expect(endWithTestOwner('/tmp/els-hc-none', () => {})).toBe(false);
  } finally { process.env[ELS_TEST_OWNER_ENV] = before; }
});
