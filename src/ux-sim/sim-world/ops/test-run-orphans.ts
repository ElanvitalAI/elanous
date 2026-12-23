// TEST-RUN-ORPHANS (OP 12-23) — nothing of a test run outlives the runner, however the runner ends.
//
// S: a remote gate went away and its deterministic test run stayed: 100 GB on a 64 GB host, one core busy, for 100 minutes. 56 headless
//    browsers of runs that had finished were still there too. The runner ends its child only from a signal handler.
// Q: what ends the child when the runner cannot (SIGKILL), and what ends a browser that a finished child left behind?
// A: real processes. One runner is killed outright while its test and the test's helper run. One test ends by itself and leaves a helper
//    that ignores TERM. In both cases every process is gone shortly after, and a runner that is still at work keeps its test. A test that
//    grows over the memory line is ended and says so, through a real `bun test` too. A `bun test` whose watch cannot measure, from the
//    start or later, passes with one warning. The periodic reaper of every host ends a browser left by an older run, and spares a young one, one with a parent and the
//    browser of a run that is still at work: a real runner's temporary folder names the process that owns it.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { planReap, type Proc } from '../../../kit/reap/index.js';
import { TEMP_ROOT_PREFIX, runDeterministicTests } from '../../../../scripts/test-deterministic.js';
import { TEST_MEMORY_RUN_ENV, endedForMemory, memoryWatchSaid, testMemoryLine, watchTestMemory } from '../../../../scripts/lib/test-memory.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const ROOT = join(import.meta.dir, '../../../..');
const RUNNER = pathToFileURL(join(import.meta.dir, '../../../../scripts/test-deterministic.ts')).href;
const TICK = 50, WAIT = 15_000; // 출처: TEST-RUN-ORPHANS the watcher looks once a second and waits two seconds before KILL
const until = async (done: () => boolean): Promise<boolean> => { for (let i = 0; i < WAIT / TICK && !done(); i++) await Bun.sleep(TICK); return done(); };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEST-RUN-ORPHANS',
  title: 'A killed test runner and a finished test leave no process behind',
  async run(ctx) {
    if (process.platform === 'win32') return { ok: true };
    const pids = new Set<number>();
    /** A runner process that starts one test child through the real door · `ends` = the child finishes and leaves its helper. */
    const start = async (name: string, ends: boolean) => {
      const file = (part: string) => join(ctx.universeRoot, `${name}.${part}`);
      const pidOf = async (part: string) => { await until(() => existsSync(file(part)) && readFileSync(file(part), 'utf8') !== ''); const pid = Number(readFileSync(file(part), 'utf8')); pids.add(pid); return pid; };
      const say = (part: string) => `require('node:fs').writeFileSync(${JSON.stringify(file(part))}, String(process.pid));`;
      writeFileSync(file('helper.js'), `process.on('SIGTERM', () => {}); ${say('helper')} setInterval(() => {}, 1000);`);
      writeFileSync(file('child.js'), `Bun.spawn({ cmd: [process.execPath, ${JSON.stringify(file('helper.js'))}], stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).unref();
        ${say('child')} ${ends ? `while (!require('node:fs').existsSync(${JSON.stringify(file('helper'))})) await Bun.sleep(20);` : 'setInterval(() => {}, 1000);'}`);
      writeFileSync(file('runner.ts'), `const { defaultSpawn } = await import(${JSON.stringify(RUNNER)});
        defaultSpawn({ cmd: [process.execPath, ${JSON.stringify(file('child.js'))}], cwd: process.cwd(), env: process.env, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit', detached: true });
        ${say('runner')} setInterval(() => {}, 1000);`);
      Bun.spawn({ cmd: [process.execPath, file('runner.ts')], stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', detached: true }).unref();
      return { runner: await pidOf('runner'), child: await pidOf('child'), helper: await pidOf('helper') };
    };
    try {
      ctx.recorder.step('runner-killed');
      const killed = await start('killed', false);
      await Bun.sleep(2_500);
      if (!alive(killed.child) || !alive(killed.helper)) return fail('ended-too-early', 'the test ended while its runner was at work');
      process.kill(killed.runner, 'SIGKILL');
      if (!await until(() => !alive(killed.child) && !alive(killed.helper))) return fail('orphan', `after the runner was killed: test alive ${alive(killed.child)} · helper alive ${alive(killed.helper)}`);

      ctx.recorder.step('test-finished');
      const ended = await start('ended', true);
      if (!await until(() => !alive(ended.helper))) return fail('leftover', 'the helper of a finished test is still alive');
      if (!alive(ended.runner)) return fail('runner-hit', 'the runner itself was ended');

      ctx.recorder.step('memory-line');
      // the big one never yields, like the scene that filled HQ: a timer of its own would never fire
      const hold = (mb: number, after: string) => {
        const child = Bun.spawn({ cmd: [process.execPath, '-e', `const b = Buffer.alloc(${mb} * 1024 * 1024, 1); ${after}`], stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', detached: true });
        pids.add(child.pid); return child.pid;
      };
      const log = join(ctx.universeRoot, 'memory.log'), RUN = 'scene-1';
      const big = hold(600, 'for (;;) await null;'), small = hold(1, 'setInterval(() => {}, 1000);'); // 출처: TEST-RUN-ORPHANS above and far below the 0.4 GB line of this scene
      for (const pid of [big, small]) watchTestMemory(pid, { maxGb: 0.4, checkSec: 1 }, log, RUN);
      if (!await until(() => !alive(big))) return fail('memory-line-ignored', 'a test over the memory line kept running');
      await Bun.sleep(1_500);
      if (!alive(small) || endedForMemory(small, RUN, log) || !endedForMemory(big, RUN, log)?.includes('the limit is 0.4 GB')) return fail('memory-line-wrong', JSON.stringify({ small: alive(small), log: readFileSync(log, 'utf8') }));
      if (!(testMemoryLine().maxGb > 0)) return fail('no-line', 'the policy has no memory line');
      if (endedForMemory(big, 'scene-2', log)) return fail('memory-line-of-another', 'another run that got the same pid is told that it was ended');

      // the same through the real entry: a plain `bun test` of this checkout, whose preload starts the watch
      ctx.recorder.step('bun-test');
      const tmp = join(ctx.universeRoot, 'tmp'); mkdirSync(tmp, { recursive: true });
      const plain = async (name: string, body: string, env: Record<string, string>) => {
        const file = join(ctx.universeRoot, `${name}.test.ts`);
        writeFileSync(file, `import { test } from 'bun:test'; test('x', async () => { ${body} }, 0);`);
        const child = Bun.spawn({ cmd: [process.execPath, 'test', file], cwd: ROOT, env: { ...process.env, TMPDIR: tmp, [TEST_MEMORY_RUN_ENV]: RUN, ...env }, stdin: 'ignore', stdout: 'ignore', stderr: 'pipe', detached: true });
        pids.add(child.pid);
        const said = new Response(child.stderr).text();
        const done = await Promise.race([child.exited, Bun.sleep(4 * WAIT).then(() => 'still running' as const)]);
        return { pid: child.pid, done, said: done === 'still running' ? '' : await said };
      };
      const endedLog = join(tmp, 'elanous-test-memory-ended.log');
      const grown = await plain('grows', 'const b = Buffer.alloc(900 * 1024 * 1024, 1); for (;;) await null; b;', { ELANOUS_TEST_MEMORY_GB_MAX: '0.8' });
      const why = endedForMemory(grown.pid, RUN, endedLog);
      if (grown.done === 'still running' || !why?.includes('the limit is 0.8 GB')) return fail('bun-test-not-watched', JSON.stringify({ ...grown, why }).slice(0, 600));
      // Nothing that keeps the watch from measuring stops a test. A host without the measuring tool: the test runs, passes, and one warning is left.
      const NOBODY = 'WARNING: nobody watches the memory of this test run';
      const bare = join(ctx.universeRoot, 'bare'); mkdirSync(bare);
      for (const [name, env, reason] of [
        ['no-tool', { PATH: bare }, 'no clock'],
        ['no-log', { TMPDIR: join(ctx.universeRoot, 'no-such-folder') }, 'ENOENT'],
      ] as const) {
        const free = await plain(name, '', env);
        if (free.done !== 0 || free.said.split(NOBODY).length !== 2 || !free.said.includes(reason)) return fail('stopped-unmeasured', JSON.stringify({ name, ...free }).slice(0, 600));
      }
      // the watch works at first and goes blind while the test runs: no size any more, or no clock any more
      for (const [name, tool, works, reason] of [
        ['no-size', process.platform === 'linux' ? 'awk' : 'perl', '[ ! -e "$0.used" ] && : > "$0.used"', 'not watched: its memory could no longer be measured'],
        ['no-clock', 'sleep', '[ "$1" = 0 ]', 'not watched: the clock of its memory watch stopped'],
      ] as const) {
        const dir = join(ctx.universeRoot, name), shim = join(dir, tool); mkdirSync(dir);
        writeFileSync(shim, `#!/bin/sh\nif ${works}; then PATH="/usr/bin:/bin"; exec ${tool} "$@"; fi\nexit 1\n`); chmodSync(shim, 0o755);
        // the test ends by itself once the warning is there: the watch looks every `check_sec`
        const lost = await plain(name, `const { readFileSync } = require('node:fs'); for (;;) { await Bun.sleep(200); try { if (readFileSync(${JSON.stringify(endedLog)}, 'utf8').includes(' pid ' + process.pid + ': not watched: ')) break; } catch {} }`, { PATH: `${dir}:${process.env.PATH}` });
        const said = memoryWatchSaid(lost.pid, RUN, endedLog);
        if (lost.done !== 0 || said.length !== 1 || !said[0]!.includes(reason)) return fail('stopped-when-blind', JSON.stringify({ name, ...lost, said }).slice(0, 600));
      }

      ctx.recorder.step('periodic-reaper');
      // the name a real runner gives its temporary folder, which is where its browsers keep their profile
      let named = '';
      await runDeterministicTests({
        argv: ['x.test.ts'], env: { PATH: process.env.PATH }, tmpdir: () => ctx.universeRoot, waitForSignal: () => new Promise(() => {}),
        mkdtempSync: prefix => { named = basename(prefix); const dir = join(ctx.universeRoot, 'run'); mkdirSync(dir); return dir; },
        spawn: () => ({ pid: process.pid, exited: Promise.resolve(0), kill: () => true }),
      });
      if (!named.startsWith(TEMP_ROOT_PREFIX) || !named.includes(String(process.pid))) return fail('unnamed-run', named);
      const HOUR = 3_600_000, dead = named.replace(String(process.pid), '77');
      const chrome = (run: string) => `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --user-data-dir=/var/tmp/${run}Ab12/.p --window-size=1,1`;
      const proc = (pid: number, ppid: number, hours: number, command: string): Proc => ({ pid, ppid, pgid: pid, ageMs: hours * HOUR, cpu: 1, command });
      const rows = [
        proc(process.pid, 90, 9, 'bun run scripts/test-deterministic.ts'), proc(90, 1, 9, 'zsh'),
        proc(21, 1, 3, chrome(dead)), proc(22, 1, 1, chrome(dead)), proc(23, 1, 3, chrome(named)), proc(24, 90, 3, chrome(dead)),
        // macOS keeps temporary files deeper, and the arguments come in any order
        proc(26, 1, 3, `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/var/folders/ab/c1_d2/T/${dead}Ab12/.p --headless`),
        proc(25, 1, 3, chrome(TEMP_ROOT_PREFIX)), // a run of before this rule: nobody knows whether it lives
        proc(31, 1, 9, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), proc(32, 1, 9, 'bun test src/a.test.ts'),
      ];
      const plan = planReap(rows, [], Date.now()).map(c => c.pid).sort((a, b) => a - b);
      return plan.join() === '21,26' ? { ok: true } : fail('reaper-plan', JSON.stringify(plan));
    } finally { for (const pid of pids) if (pid > 1) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  },
}];
