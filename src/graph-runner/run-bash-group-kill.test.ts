// LOOP-TICK-ORPHANS (11-30 20:3x): a timed-out cmd node must stop the command bash forked, not only the bash wrapper.
// The wrapper shape is the loop-agent tick recipe: `bash -c '<cmd> && echo ok || echo fail'` (bash forks <cmd>).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realRunBash } from './runner.js';

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('realRunBash process-group stop', () => {
  test('timeout kills the forked command too (no orphan)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-bash-group-'));
    const pidFile = join(dir, 'child.pid');
    // the inner sh records its pid then sleeps; the `&& … || …` tail keeps bash from exec-ing it
    const body = `sh -c 'echo $$ > "${pidFile}"; exec sleep 30' && echo '{"outcome":"ok"}' || echo '{"outcome":"fail"}'`;
    const run = realRunBash(() => true, 200);
    const started = Date.now();
    await expect(run(body, { timeoutMs: 500 })).rejects.toMatchObject({ killed: true }); // 출처: #41019 LOOP-TICK-ORPHANS — short test deadline, real process
    expect(Date.now() - started).toBeLessThan(5_000); // 출처: #41019 LOOP-TICK-ORPHANS — short test deadline, real process
    const inner = Number(readFileSync(pidFile, 'utf8').trim());
    expect(inner).toBeGreaterThan(1); // 출처: #41019 LOOP-TICK-ORPHANS — short test deadline, real process
    await sleep(400);
    expect(alive(inner)).toBe(false);
  });

  test('a child that ignores SIGTERM is SIGKILLed after the grace', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-bash-group-'));
    const pidFile = join(dir, 'child.pid');
    const body = `sh -c 'trap "" TERM; echo $$ > "${pidFile}"; while :; do sleep 1; done' && echo ok || echo fail`;
    const run = realRunBash(() => true, 300);
    await expect(run(body, { timeoutMs: 400 })).rejects.toBeDefined(); // 출처: #41019 LOOP-TICK-ORPHANS — short test deadline, real process
    const inner = Number(readFileSync(pidFile, 'utf8').trim());
    await sleep(1_200);
    expect(alive(inner)).toBe(false);
  });

  test('a normal command still resolves with its output and exit code', async () => {
    const run = realRunBash(() => true);
    expect(await run(`echo '{"outcome":"ok"}'`, { timeoutMs: 5_000 })).toEqual({ stdout: '{"outcome":"ok"}\n', stderr: '', exitCode: 0 }); // 출처: #41019 LOOP-TICK-ORPHANS — short test deadline, real process
    expect((await run('exit 3', { timeoutMs: 5_000 })).exitCode).toBe(3); // 출처: #41019 LOOP-TICK-ORPHANS — short test deadline, real process
  });

  test('abort stops the group too', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'run-bash-group-'));
    const pidFile = join(dir, 'child.pid');
    const ac = new AbortController();
    const run = realRunBash(() => true, 200);
    const p = run(`sh -c 'echo $$ > "${pidFile}"; exec sleep 30' && echo ok || echo fail`, { signal: ac.signal });
    await sleep(300);
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    const inner = Number(readFileSync(pidFile, 'utf8').trim());
    await sleep(400);
    expect(alive(inner)).toBe(false);
  });

  test('stdout and stderr each get their own output budget (sum may exceed one stream)', async () => {
    const run = realRunBash(() => true);
    // 6 MiB to each stream: each under the per-stream budget, the sum over it
    const r = await run(`head -c 6291456 /dev/zero; head -c 6291456 /dev/zero >&2`, { timeoutMs: 60_000 }); // 출처: #41019 Terra r1 MF1 — per-stream maxBuffer
    expect(r.exitCode).toBe(0);
    expect(r.stdout.length).toBe(6291456); // 출처: #41019 Terra r1 MF1 — literal 6 MiB
    expect(r.stderr.length).toBe(6291456); // 출처: #41019 Terra r1 MF1 — literal 6 MiB
  });
});
