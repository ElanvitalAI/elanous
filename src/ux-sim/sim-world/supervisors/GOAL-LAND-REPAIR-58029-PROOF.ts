import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cheapResult, cheapScript, noteWideCheck, wideCheckDue } from '../../../kit/gate-desk/cheap-check.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { landedPrs } from '../../../kit/gate-desk/main-suite.js';
import { liveDeskStore, liveDispatch, runJobOnce } from '../../../kit/gate-desk/live.js';
import { readPullEnvelope } from '../../../kit/gate-desk/pull.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58029-PROOF',
  title: 'PR #58029: what a check leaves out, and the nightly run of main that answers it',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    const state = join(ctx.universeRoot, 'state');
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, text: string) => writeFileSync(join(repo, path), text);

    git('init', '-qb', 'main');
    git('config', 'user.name', 'Sim');
    git('config', 'user.email', 'sim@example.invalid');
    put('hub.ts', 'export const hub = 1;\n');
    put('hub.test.ts', "import { test } from 'bun:test'; test('fixed', () => {});\n");
    put('omitted.test.ts', "import { test } from 'bun:test'; import { hub } from './hub'; test('omitted', () => { if (!hub) throw Error('bad'); });\n");
    put('scripts/ci-isolation-hardcode-gate.ts', "console.log('[isolation-gate] PASS');\n");
    git('add', '.');
    git('commit', '-qm', 'main');
    const main = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', main);

    git('checkout', '-qb', 'pr-58029');
    put('hub.ts', 'export const hub = 2;\n');
    git('add', '.');
    git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD');

    const job = { params: { pr: '58029', head, main } } as unknown as Job;
    const cheapRun = spawnSync('bun', ['-e', cheapScript(job.params, { tests: [], timeoutSec: 60, perTestTimeoutSec: 60, affectedBudgetSec: 0 })], { cwd: repo, encoding: 'utf8' });
    const receipt = (cheapResult(job, cheapRun.status ?? -1, cheapRun.stdout, cheapRun.stderr) as { receipt?: Record<string, unknown> }).receipt;
    const store = liveDeskStore(state);
    noteWideCheck(store, state, job, receipt, 0);
    const dueRows = wideCheckDue(state);
    if (cheapRun.status !== 0 || dueRows.length !== 1 || JSON.stringify(dueRows[0]?.late) !== '["omitted.test.ts"]') {
      return simWorldFailure(`Expected one due row with omitted.test.ts; got ${JSON.stringify({ status: cheapRun.status, dueRows })}`);
    }

    // What was left out waits for the nightly run of main: 22:00 in Seoul, one job for each piece, the same commit for all.
    const at = 13 * 3_600_000, night = { room: () => [], launch: () => null, mainSuite: { main: () => git('rev-parse', 'main'), files: () => [], landed: () => landedPrs(git('log', '--format=%s', 'main')), board: () => { throw Error('unused'); }, unfinished() {} } };
    liveDispatch(state, at - 1, night);
    if (store.list().length !== 0) return simWorldFailure('A piece was asked for before the night');
    liveDispatch(state, at, night);
    const asked = store.list('main-suite-').length;
    liveDispatch(state, at + 1, night);
    const jobs = store.list('main-suite-');
    if (asked < 2 || jobs.length !== asked || jobs.some(j => j.params.head !== main || j.status !== 'queued')) {
      return simWorldFailure(`Expected every piece of one main once; got ${asked}, then ${jobs.length}`);
    }

    const wideJob = jobs[0]!;
    store.write({ ...wideJob, status: 'running', host: 'sim-host', startedAt: new Date(at).toISOString() });
    const runner: GateRemoteRunner = {
      local: (_cmd, args) => ({ rc: 0, stdout: args[0] === 'cat-file' ? 'commit' : main, stderr: '' }),
      ssh: () => ({ rc: 255, stdout: '', stderr: 'unused' }),
    };
    const staged = runJobOnce(state, wideJob.key, () => at, { pregateBoundary: { runner, seatState: state, pull: true } });
    const envelope = staged?.remoteRun?.id ? readPullEnvelope(state, staged.remoteRun.id) : null;
    if (
      staged?.remoteRun?.transport !== 'pull' ||
      !envelope ||
      envelope.head !== main ||
      !envelope.script.includes('night-piece.ts') ||
      envelope.timeoutMs !== 5_400_000
    ) {
      return simWorldFailure(`Expected a pull envelope with one piece of the suite; got ${JSON.stringify({ staged, envelope })}`);
    }

    // Every piece ends with an answer. The PR is still open, so its row stays; the night after its landing answers it.
    const finishNight = (now: number) => {
      for (const j of store.list('main-suite-')) {
        if (store.read(j.key)!.status === 'done') continue;
        const path = join(store.root, 'receipts', j.key, 'receipt.json');
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, JSON.stringify({ failures: [], ran: 1, left: [] }));
        store.write({ ...store.read(j.key)!, status: 'done', endedAt: new Date(now).toISOString(), result: { rc: 0 } });
      }
      liveDispatch(state, now + 2, night);
    };
    finishNight(at);
    if (wideCheckDue(state).length !== 1) return simWorldFailure('A night of a main without the PR dropped its row');
    git('checkout', '-q', 'main');
    git('merge', '--squash', head);
    git('commit', '-qm', 'Land PR (#58029)');
    const next = at + 24 * 3_600_000;
    liveDispatch(state, next, night);
    finishNight(next);
    if (wideCheckDue(state).length) return simWorldFailure('The night after the landing left the row of the PR open');

    ctx.recorder.event('land.repair.58029', { pr: 58029, jobKey: wideJob.key, transport: staged.remoteRun.transport });
    return { ok: true };
  },
}];
