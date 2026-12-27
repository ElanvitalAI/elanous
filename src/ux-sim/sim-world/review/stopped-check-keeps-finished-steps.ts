import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { buildPregateLightScript, liveDeskStore, loadJobKinds, loadPregateStepCheckpoints, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';

export const stoppedCheck: SimWorldScenario = {
  id: 'STOPPED-CHECK-KEEPS-FINISHED-STEPS',
  title: 'A memory-stopped check resumes at the last step',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'repo');
    const stateRoot = join(root, 'state');
    const seatState = join(root, 'seat');
    const log = join(root, 'steps.log');
    mkdirSync(repo, { recursive: true });
    mkdirSync(seatState, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    const put = (path: string, content: string) => { const dest = join(repo, path); mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, content); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'Scene'); git('config', 'user.email', 'scene@example.invalid');
    put('README.md', 'base\n');
    put('scripts/ci-typecheck-changed.ts', "import { appendFileSync } from 'node:fs'; appendFileSync(process.env.STEPS_LOG!, 'changed-tsc\\n');\n");
    put('scripts/ci-public-export-import-gate.ts', "import { appendFileSync } from 'node:fs'; // --new-since\nappendFileSync(process.env.STEPS_LOG!, 'public-imports\\n'); if (process.env.STOP_LAST === '1') process.kill(process.ppid, 'SIGKILL');\n");
    git('add', '.'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    put('src/mod.ts', 'export const x = 1;\n');
    put('src/mod.test.ts', "import { test, expect } from 'bun:test'; import { appendFileSync } from 'node:fs'; test('fixture', () => { appendFileSync(process.env.STEPS_LOG!, 'focused\\n'); expect(1).toBe(1); });\n");
    git('add', '.'); git('commit', '-qm', 'head');
    const head = git('rev-parse', 'HEAD');
    const execute = (script: string, stop: boolean) => spawnSync(process.execPath, ['-e', script], { cwd: repo, encoding: 'utf8', env: { ...process.env, STEPS_LOG: log, STOP_LAST: stop ? '1' : '0' } });
    // The real check process dies in the last step, after its earlier checkpoint lines were flushed.
    const first = execute(buildPregateLightScript(null, null, []), true);
    if (first.signal !== 'SIGKILL') return { ok: false, diff: `fixture did not stop in last step: ${first.status}/${first.signal} ${first.stderr}` };
    const stdout = Buffer.from(first.stdout);
    const stderr = Buffer.from('CHECK_BOX_MEMORY limit\n');
    const runner: GateRemoteRunner = {
      local: () => ({ rc: 0, stdout: '', stderr: '' }),
      ssh: (_host, script) => script.includes('touch collected')
        ? { rc: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
        : { rc: 0, stdout: Buffer.concat([Buffer.from(`125 100\n${stdout.length} ${stderr.length}\n`), stdout, stderr]), stderr: Buffer.alloc(0) },
    };
    const store = liveDeskStore(stateRoot);
    const now = 1_700_000_000_000;
    const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'scene', params: { pr: '42001', head } }, now).job;
    store.write({ ...job, status: 'running', host: 'fixture', attempt: 1, startedAt: new Date(now).toISOString(), remoteRun: { id: 'a'.repeat(32), delta: null } });
    const stopped = runJobOnce(stateRoot, job.key, () => now + 1000, { expectedAttempt: 1, pregateBoundary: { seatState, runner, pull: false } });
    const saved = loadPregateStepCheckpoints(stateRoot, '42001', head);
    const names = saved.map(c => c.name);
    const events = readFileSync(join(deskRoot(stateRoot), 'events.jsonl'), 'utf8');
    const stopEvent = events.split('\n').filter(Boolean).map(line => JSON.parse(line)).find(event => event.ev === 'pregate-stopped-checkpoints');
    if (stopped?.status !== 'failed' || JSON.stringify(names) !== JSON.stringify(['diff-check', 'focused', 'changed-tsc']) || stopEvent?.stop !== 'memory' || stopEvent.saved !== 3) {
      return { ok: false, diff: `memory collection: ${stopped?.status}, saved ${names}, events ${events}` };
    }
    // Same head and same inputs: the real script must use its hashes and run only the last step.
    const retry = runPregateLightJob({ ...job, host: 'fixture-2', attempt: 2 }, {
      stateRoot, seatState, timeoutMs: 60_000, ratchet: null, ensureCommit: () => ({ ok: true }),
      runRemote: (_head, script) => { const r = execute(script, false); return { kind: 'done', rc: r.status ?? 1, stdout: r.stdout, stderr: r.stderr, ms: 50 }; },
    });
    const runs = readFileSync(log, 'utf8').trim().split('\n');
    ctx.recorder.event('memory-stop-and-retry', { saved: names, runs, result: 'rc' in retry ? retry.rc : null });
    if (!('rc' in retry) || retry.rc !== 0 || JSON.stringify(runs) !== JSON.stringify(['focused', 'changed-tsc', 'public-imports', 'public-imports'])) {
      return { ok: false, diff: `retry result ${JSON.stringify(retry)}, runs ${runs}` };
    }
    return { ok: true };
  },
};
export const simWorldScenarios = [stoppedCheck];
