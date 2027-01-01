import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { landedBatchScript, landedRiders, liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { acceptPullReceipt, makePullReceiptUpload, readPullEnvelope } from '../../../kit/gate-desk/pull.js';
import { requiredSceneFixture } from '../../../kit/gate-desk/main-trip-fixture.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RECEIPT-LONG-TEST-KEEPS-SHARES',
  title: 'A long test leaves time for the other pull requests',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'long-test');
    mkdirSync(root, { recursive: true });
    const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
    const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'Scene'); git('config', 'user.email', 'scene@example.invalid');
    requiredSceneFixture(root, put); put('package.json', '{"name":"share-scene"}'); git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    const heads: string[] = [];
    for (const name of ['a-slow', 'b-fast', 'c-fast']) {
      put(`src/${name}.test.ts`, '// external test runner fixture\n'); git('add', '.'); git('commit', '-qm', name); heads.push(git('rev-parse', 'HEAD'));
    }
    const realBun = process.execPath;
    // The fake outside runner waits to model a ten-minute file without making the simulation take ten minutes.
    put('fake/bun', `#!/bin/sh\nif [ "$1" = install ]; then exit 0; fi\nif [ "$1" = test ]; then if [ "$SCENE_RED" = 1 ] && [ "$2" = ./src/b-two.test.ts ]; then exit 1; fi; case "$2" in *a-slow*|*a-shared*) exec sleep "$SCENE_SLOW";; *) if [ -n "$SCENE_FAST" ]; then exec sleep "$SCENE_FAST"; fi;; esac; exit 0; fi\nexec "${realBun}" "$@"\n`);
    chmodSync(join(root, 'fake/bun'), 0o755);
    const job: Job = { schema: 1, key: 'one', kind: 'pregate-light', by: 'JUDGE', status: 'running', attempt: 1,
      params: { pr: '1', head: heads[0]!, merged: 'true', on_main: heads[2]! }, submittedAt: '', queuedAt: '', updatedAt: '' };
    const riders = heads.slice(1).map((head, i) => ({ key: String(i + 2), pr: String(i + 2), head }));
    // source: src/ux-sim/sim-world/judge/main-receipt-test-has-its-time.ts — accelerated deadline and fake process timing.
    const run = (others: typeof riders, slow: string) => {
      const script = landedBatchScript('', others, { tripsAtOnce: 1, max: 3, eachSec: 60, startWithinSec: 60 }, job,
        { ratchet: { tests: [], timeoutSec: 10 }, timeoutMin: 1.07 });
      const r = spawnSync(realBun, ['-e', script], { cwd: root, encoding: 'utf8', timeout: 15000, env: { ...process.env, PATH: `${join(root, 'fake')}:${process.env.PATH}`, SCENE_SLOW: slow } });
      if (r.status !== 0) throw Error(`batch failed: ${r.stderr}`);
      return r.stdout.split('\n').filter(s => s.startsWith('__GATE_DESK_MAIN__ ')).map(s => JSON.parse(s.slice('__GATE_DESK_MAIN__ '.length)));
    };
    const multi = run(riders, '10');
    const solo = run([], '2');
    const actual = { multi: multi.map((r: any) => [r.pr, r.verdict]), solo: solo.map((r: any) => [r.pr, r.verdict]) };
    const expected = { multi: [['1', 'unmeasured'], ['2', 'green'], ['3', 'green']], solo: [['1', 'green']] };
    const failures: string[] = [];
    const equal = (name: string, want: unknown, got: unknown) => { if (JSON.stringify(want) !== JSON.stringify(got)) failures.push(`${name}: expected ${JSON.stringify(want)}, observed ${JSON.stringify(got)}`); };
    equal('separate scopes and solo', expected, actual);

    // Two PRs own the same slow test, and each has another file. Exercise the real desk collection twice.
    git('checkout', '-qb', 'shared', base);
    put('src/a-shared.test.ts', '// first version\n'); put('src/z-one.test.ts', '// first PR\n');
    // source: 내부 문서 `SIMKIT` — many files exercise exhaustion rather than one timeout.
    for (let i = 0; i < 24; i++) put(`src/z-extra-${String(i).padStart(2, '0')}.test.ts`, '// extra file\n');
    git('add', '.'); git('commit', '-qm', 'first');
    const first = git('rev-parse', 'HEAD');
    put('src/a-shared.test.ts', '// second version\n'); put('src/b-two.test.ts', '// second PR\n'); git('add', '.'); git('commit', '-qm', 'second');
    const second = git('rev-parse', 'HEAD');
    put('src/c-three.test.ts', '// third PR\n'); git('add', '.'); git('commit', '-qm', 'third');
    const third = git('rev-parse', 'HEAD');
    const state = join(root, 'desk'), store = liveDeskStore(state), kinds = loadJobKinds();
    const keys = [first, second, third].map((head, i) => submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: String(i + 11), head, merged: 'true', on_main: third } }, Date.now()).job.key);
    const runner = { local: (_cmd: string, args: string[]) => { if (args[0] === 'push') return { rc: 0, stdout: '', stderr: '' }; const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); return { rc: r.status, stdout: r.stdout, stderr: r.stderr }; }, ssh: () => { throw Error('unexpected ssh'); } };
    const step = (key = keys[0]!) => runJobOnce(state, key, Date.now, { pregateBoundary: { runner, seatState: state, pull: true }, onPregateLightDone() {} });
    const trip = (host: string, slow: string) => {
      const current = store.read(keys[0]!)!;
      store.write({ ...current, status: 'running', host, startedAt: new Date().toISOString() });
      step();
      const launched = store.read(keys[0]!)!;
      const envelope = launched.remoteRun && readPullEnvelope(state, launched.remoteRun.id);
      if (!envelope) throw Error('real desk did not launch the trip');
      equal(`${host}/riders`, ['12', '13'], launched.riders?.map(r => r.pr).sort());
      // source: src/ux-sim/sim-world/judge/main-receipt-test-has-its-time.ts — accelerated test deadline.
      const script = landedBatchScript('', launched.riders ?? [], { tripsAtOnce: 1, max: 3, eachSec: 60, startWithinSec: 60 }, launched,
        { ratchet: { tests: [], timeoutSec: 10 }, timeoutMin: 1.07 });
      const r = spawnSync(realBun, ['-e', script], { cwd: root, encoding: 'utf8', timeout: 15000, env: { ...process.env, PATH: `${join(root, 'fake')}:${process.env.PATH}`, SCENE_SLOW: slow } });
      if (r.status !== 0) throw Error(`batch failed: ${r.stderr}`);
      equal(`${host}/upload`, true, acceptPullReceipt(state, makePullReceiptUpload(envelope, { rc: 0, stdout: r.stdout, stderr: '\n__GATE_REMOTE_RC=0\n', ms: 1 })).ok);
      step();
    };
    trip('server-a', '0');
    equal('first measured', [1, 1, 1], keys.map(k => (store.read(k) as any).mainMeasurements?.length));
    trip('server-b', '10');
    const rows = keys.map(k => store.read(k) as any);
    equal('shared test requeued after second trip', ['queued', 'queued', 'done'], rows.map(j => j.status));
    equal('previous observations preserved', [1, 1, 2], rows.map(j => j.mainMeasurements?.length));
    equal('reason names shared test', ['main measurement time share exhausted by src/a-shared.test.ts', 'main measurement time share exhausted by src/a-shared.test.ts'], rows.slice(0, 2).map(j => j.mainShareRetry?.why));
    // source: 내부 문서 `SIMKIT` — two available trip slots check that retries still run alone.
    equal('shared retry runs alone as leader', [], landedRiders({ ...rows[0], status: 'running', host: 'server-c' }, store.open(), { tripsAtOnce: 2, max: 3 }));
    equal('shared retry cannot ride another trip', [], landedRiders({ ...rows[2], status: 'running', host: 'server-c' }, rows.slice(0, 2), { tripsAtOnce: 2, max: 3 }));
    step();
    equal('repeated collection keeps one retry', ['queued', 'queued', 'done'], keys.map(k => store.read(k)?.status));
    for (const key of keys.slice(0, 2)) {
      const pending = store.read(key)!;
      store.write({ ...pending, status: 'running', host: 'server-c', startedAt: new Date().toISOString() });
      step(key);
      const solo = store.read(key)!;
      const soloEnvelope = solo.remoteRun && readPullEnvelope(state, solo.remoteRun.id);
      if (!soloEnvelope) throw Error('solo retry did not launch');
      equal('retry has no riders', [], solo.riders ?? []);
      // source: src/ux-sim/sim-world/judge/main-receipt-test-has-its-time.ts — accelerated test deadline.
      const soloScript = landedBatchScript('', [], { tripsAtOnce: 1, max: 3, eachSec: 60, startWithinSec: 60 }, solo,
        { ratchet: { tests: [], timeoutSec: 10 }, timeoutMin: 1.07 });
      const soloWork = spawnSync(realBun, ['-e', soloScript], { cwd: root, encoding: 'utf8', timeout: 15000, env: { ...process.env, PATH: `${join(root, 'fake')}:${process.env.PATH}`, SCENE_SLOW: '0' } });
      if (soloWork.status !== 0) throw Error(`solo retry failed: ${soloWork.stderr}`);
      equal('solo upload', true, acceptPullReceipt(state, makePullReceiptUpload(soloEnvelope, { rc: 0, stdout: soloWork.stdout, stderr: '\n__GATE_REMOTE_RC=0\n', ms: 1 })).ok);
      step(key);
    }
    equal('each retry completes with two real measurements', ['done', 'done', 'done'], keys.map(k => store.read(k)?.status));
    equal('solo retries keep first host', [['server-a', 'server-c'], ['server-a', 'server-c']], keys.slice(0, 2).map(k => (store.read(k) as any).mainMeasurements?.map((m: any) => m.host)));

    // source: 내부 문서 `SIMKIT` — compressed clock keeps the deadline-exhaustion scene fast.
    const deadlineState = join(root, 'deadline'), deadlineStore = liveDeskStore(deadlineState);
    const deadlineKeys = [first, second, third].map((head, i) => submit(deadlineStore, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: String(i + 21), head, merged: 'true', on_main: third } }, Date.now()).job.key);
    const deadlineStep = () => runJobOnce(deadlineState, deadlineKeys[0]!, Date.now, { pregateBoundary: { runner, seatState: deadlineState, pull: true }, onPregateLightDone() {} });
    const d = deadlineStore.read(deadlineKeys[0]!)!;
    deadlineStore.write({ ...d, status: 'running', host: 'server-a', startedAt: new Date().toISOString() });
    deadlineStep();
    const launched = deadlineStore.read(deadlineKeys[0]!)!;
    const envelope = launched.remoteRun && readPullEnvelope(deadlineState, launched.remoteRun.id);
    if (!envelope) throw Error('deadline trip did not launch');
    const script = landedBatchScript('', launched.riders ?? [], { tripsAtOnce: 1, max: 3, eachSec: 60, startWithinSec: 60 }, launched,
      { ratchet: { tests: [], timeoutSec: 10 }, timeoutMin: 1.02 });
    const work = spawnSync(realBun, ['-e', script], { cwd: root, encoding: 'utf8', timeout: 15000, env: { ...process.env, PATH: `${join(root, 'fake')}:${process.env.PATH}`, SCENE_SLOW: '10', SCENE_FAST: '1', SCENE_RED: '1' } });
    if (work.status !== 0) throw Error(`deadline batch failed: ${work.stderr}`);
    equal('deadline upload', true, acceptPullReceipt(deadlineState, makePullReceiptUpload(envelope, { rc: 0, stdout: work.stdout, stderr: '\n__GATE_REMOTE_RC=0\n', ms: 1 })).ok);
    deadlineStep();
    const deadlineRows = deadlineKeys.map(k => deadlineStore.read(k) as any);
    equal('deadline affected PRs explicitly requeued', ['queued', 'queued', 'queued'], deadlineRows.map(j => j.status));
    equal('deadline reasons identify a test', [true, false, true], deadlineRows.map(j => j.mainShareRetry?.why.startsWith('main measurement time share exhausted by src/') === true));
    equal('actual red remains a red measurement', 'red', deadlineRows[1]?.mainMeasurements?.[0]?.verdict);
    equal('deadline contains unstarted work', true, deadlineRows.some(j => j.mainShareRetry?.observation.results.some((r: any) => r.notStarted === true && r.exit === null && !!r.shareBlockedBy)));
    ctx.recorder.event('measurements', { actual, failures });
    return failures.length ? simWorldFailure(failures.join('\\u2028')) : { ok: true };
  },
}];
