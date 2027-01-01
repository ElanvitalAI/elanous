import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { submit, type Job } from '../../../kit/gate-desk/index.js';
import { buildPregateLightScript, liveDeskStore, loadJobKinds, loadPregateStepCheckpoints, runJobOnce } from '../../../kit/gate-desk/live.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';

const ARGUMENT_BYTES = 128 * 1024;
const STOP = 15 * 60, AGAIN = 40 * 60; // seconds after the first step ended

/** RESUMED-CHECK-STARTS, RESUMED-CHECK-KEEPS-ITS-MAIN (12-28). A check is stopped after its long steps, one of which wrote a long log, and main moves. The
 *  second attempt has to start at all (one argument of a Linux program is 128 KB) and has to do the last step only, on the main of the first. 12-29: it
 *  starts 25 minutes after the stop, 40 after the first step ended. Once main changes a file those steps measured, they are done again on the main of now. */
export const resumedCheck: SimWorldScenario = {
  id: 'RESUMED-CHECK-GOES-ON',
  title: 'The second attempt of a stopped check starts and does only what is left',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'repo'), stateRoot = join(root, 'state'), seatState = join(root, 'seat'), log = join(root, 'steps.log');
    for (const dir of [repo, seatState]) mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    const put = (path: string, content: string) => { const dest = join(repo, path); mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, content); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'Scene'); git('config', 'user.email', 'scene@example.invalid');
    put('README.md', 'base\n');
    put('scripts/ci-typecheck-changed.ts', "import { appendFileSync } from 'node:fs'; appendFileSync(process.env.STEPS_LOG!, 'types\\n');\n");
    put('scripts/ci-public-export-import-gate.ts', "import { appendFileSync } from 'node:fs'; // --new-since\nappendFileSync(process.env.STEPS_LOG!, 'imports\\n'); if (process.env.STOP_LAST === '1') process.kill(process.ppid, 'SIGKILL');\n");
    git('add', '.'); git('commit', '-qm', 'base');
    const first = git('rev-parse', 'HEAD');
    put('README.md', 'main moved\n'); git('commit', '-qam', 'main moved');
    const next = git('rev-parse', 'HEAD'); git('reset', '-q', '--hard', first);
    git('update-ref', 'refs/remotes/origin/main', first);
    put('src/mod.ts', 'export const x = 1;\n');
    // Lines that no packing makes small for nothing: each has its own number.
    put('src/mod.test.ts', "import { test, expect } from 'bun:test'; import { appendFileSync } from 'node:fs'; test('fixture', () => { appendFileSync(process.env.STEPS_LOG!, 'tests\\n'); for (let i = 0; i < 4000; i++) console.log('line ' + i + ' of a long log of one test run'); expect(1).toBe(1); });\n");
    git('add', '.'); git('commit', '-qm', 'head');
    const head = git('rev-parse', 'HEAD');
    const execute = (script: string, stop: boolean) => spawnSync(process.execPath, ['-e', script], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, STEPS_LOG: log, STOP_LAST: stop ? '1' : '0' } });

    const start = Date.now(), at = (sec: number) => () => start + sec * 1000;
    const store = liveDeskStore(stateRoot);
    const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'scene', params: { pr: '42002', head } }, start - 1000).job;
    const stopped = execute(buildPregateLightScript(null, null, []), true);
    if (stopped.signal !== 'SIGKILL') return { ok: false, diff: `the first attempt did not stop in its last step: ${stopped.status} ${stopped.stderr.slice(-300)}` };

    const out = Buffer.from(stopped.stdout), err = Buffer.from('CHECK_BOX_MEMORY limit\n');
    let launched = '', ended = true;
    const runner: GateRemoteRunner = {
      local: (_cmd, args) => args[0] === 'diff' ? { rc: 0, stderr: '', stdout: git(...args) } : ({ rc: 0, stderr: '', stdout: args[0] === 'cat-file' ? 'commit\n' : args[0] === 'rev-parse' ? `${args.map(a => /^[0-9a-f]{40}/u.exec(a)?.[0]).find(Boolean) ?? next}\n` : '' }),
      ssh: (_host, script) => {
        if (ended && !script.includes('touch collected')) return { rc: 0, stdout: Buffer.concat([Buffer.from(`125 100\n${out.length} ${err.length}\n`), out, err]), stderr: Buffer.alloc(0) };
        const run = /cat > run <<'END_([0-9a-f]+)'/u.exec(script);
        if (run) launched = script;
        return { rc: 0, stdout: Buffer.from(run ? `${run[1]}\n` : ''), stderr: Buffer.alloc(0) };
      },
    };
    const boundary = { seatState, runner, pull: false };
    store.write({ ...job, status: 'running', host: 'one', attempt: 1, startedAt: new Date(start).toISOString(), remoteRun: { id: 'a'.repeat(32), delta: null } });
    runJobOnce(stateRoot, job.key, at(STOP), { expectedAttempt: 1, pregateBoundary: boundary });
    const saved = loadPregateStepCheckpoints(stateRoot, '42002', head);
    if (saved.map(c => c.name).join() !== 'diff-check,focused,changed-tsc') return { ok: false, diff: `saved after the stop: ${saved.map(c => c.name)}` };

    // Main moves, and the same job starts again on another server.
    git('update-ref', 'refs/remotes/origin/main', next);
    ended = false;
    const startAgain = (row: Job, attempt: number, sec: number) => {
      const { remoteRun: _run, result: _result, endedAt: _ended, ...rest } = row;
      store.write({ ...rest, status: 'running', host: 'two', attempt, startedAt: new Date(start + sec * 1000).toISOString() });
    };
    startAgain(store.read(job.key)!, 2, AGAIN);
    runJobOnce(stateRoot, job.key, at(AGAIN), { expectedAttempt: 2, pregateBoundary: boundary });
    const script = buildPregateLightScript(null, null, [], saved), bytes = Buffer.byteLength(script) + 1;
    const main = /update-ref refs\/remotes\/origin\/main ([0-9a-f]{40})/u.exec(launched)?.[1];
    if (main) git('update-ref', 'refs/remotes/origin/main', main);
    const retry = execute(script, false), runs = readFileSync(log, 'utf8').trim().split('\n');
    // Main changes a file the finished steps measured: the next attempt does them again.
    const mod = git('commit-tree', `${head}^{tree}`, '-p', next, '-m', 'main changes the same file');
    git('update-ref', 'refs/remotes/origin/main', mod);
    launched = '';
    startAgain(store.read(job.key)!, 3, AGAIN + 60);
    runJobOnce(stateRoot, job.key, at(AGAIN + 60), { expectedAttempt: 3, pregateBoundary: boundary });
    const underMain = /update-ref refs\/remotes\/origin\/main ([0-9a-f]{40})/u.exec(launched)?.[1];
    git('update-ref', 'refs/remotes/origin/main', next);
    // A later job for the same head is another question: it gets the main of now.
    launched = '';
    store.write({ ...store.read(job.key)!, status: 'failed', endedAt: new Date(start + (AGAIN + 80) * 1000).toISOString() });
    const other = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'scene', params: { pr: '42002', head, regate: 'main-moved' } }, start + (AGAIN + 90) * 1000).job;
    startAgain(other, 1, AGAIN + 90);
    runJobOnce(stateRoot, other.key, at(AGAIN + 90), { expectedAttempt: 1, pregateBoundary: boundary });
    const otherMain = /update-ref refs\/remotes\/origin\/main ([0-9a-f]{40})/u.exec(launched)?.[1];

    ctx.recorder.event('resumed-check', { bytes, main: main === first ? 'first' : main === next ? 'next' : 'none', runs, other: otherMain === next ? 'next' : 'other', rc: retry.status });
    const wrong = [bytes > ARGUMENT_BYTES && `the script is one argument of ${bytes} bytes, Linux takes ${ARGUMENT_BYTES}`,
      main !== first && `the second attempt runs on ${main === next ? 'the main of now' : 'no main'}`,
      runs.join() !== 'tests,types,imports,imports' && `steps done: ${runs}`, retry.status !== 0 && `the second attempt ended ${retry.status}`,
      underMain !== next && `main changed a file the finished steps measured, and the next attempt runs on ${underMain === first ? 'the old main' : 'no main'}`,
      otherMain !== next && `a new job got ${otherMain === first ? 'the main of the stopped one' : 'no main'}: ${JSON.stringify(store.read(other.key)?.result ?? store.read(other.key)?.status)}`].filter(Boolean);
    return wrong.length ? { ok: false, diff: wrong.join(' | ') } : { ok: true };
  },
};
export const simWorldScenarios = [resumedCheck];
