import { requiredSceneFixture } from '../../../kit/gate-desk/main-trip-fixture.js';
// Real git, shipped runJobOnce launch/collect and receipt reader; only transport and the test/scene executables stand in.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, liveSubmitAsk, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { acceptPullReceipt, makePullReceiptUpload, readPullEnvelope } from '../../../kit/gate-desk/pull.js';
import { pregateLaneDir, readPregateReceipt } from '../../../kit/receipt/index.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-MAIN-TRIP-RECEIPTS', title: 'One main checkout, one union, two independent servers and five own receipts',
  async run(ctx) {
    const failures: string[] = [];
    const equal = (part: string, expected: unknown, observed: unknown) => {
      const why: Record<string, string> = {
        'main-dependencies': 'Dependencies were not installed once at the measured main commit',
        'each-file-once': 'Test files did not run exactly once on this server', 'each-scene-once': 'Named scenes did not run exactly once on this server',
        'checkout-once': 'This server did not check out the pinned main exactly once', 'main-only': 'This server measured a different commit',
        'first-requeued': 'The first result did not leave the job in its required queue state', 'first-host-kept': 'The job lost its first server result',
        'first-scope-kept': 'The job lost its first measured commit or scope', 'exactly-two-measurements': 'The job kept the wrong number of measurements',
        'avoid-first-server': 'The job did not exclude its first server', 'same-server-refused': 'The first server was allowed to run again',
        'own-fields': 'The receipt has missing or incorrect identity, servers, tests or scenes', 'green-receipt': 'The green receipt decision is wrong for this input',
        'no-red-receipt': 'A refused or unmeasured job received a red receipt', 'not-measured': 'A run that measured nothing was classified as a code result',
        'refused': 'The reader accepted an incomplete or invalid main receipt', 'test-timeout': 'The test runner received the wrong timeout',
        'only-same-main-riders': 'The trip carried the wrong set of jobs for its pinned main commit', 'exact-green-count': 'The trip wrote the wrong number of green receipts',
        'first-no-lane-receipts': 'A lane receipt appeared after only one server', 'first-no-receipts': 'A job receipt appeared after only one server',
        'single-server-receipt': 'A job without on_main changed its legacy behavior', 'closed-without-receipt': 'An uncovered job did not close without a receipt',
        'submit-main': 'The submit door answered a pinned main ask with a legacy receipt', 'submit-legacy': 'The submit door changed legacy receipt reuse',
        'dispatch-main-queued': 'The dispatch door closed a pinned main ask on a legacy receipt', 'dispatch-legacy-answered': 'The dispatch door stopped answering legacy asks',
      };
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: ${why[part.split('/').at(-1)!] ?? 'The shipped desk returned the wrong result for this input'}; expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
    };
    const root = mkdtempSync(join(ctx.universeRoot, 'one-main-')), repo = join(root, 'repo'), bin = join(root, 'bin');
    mkdirSync(repo); mkdirSync(bin);
    const gitBin = execFileSync('which', ['git'], { encoding: 'utf8', timeout: 60000 }).trim();
    const git = (...args: string[]) => execFileSync(gitBin, args, { cwd: repo, encoding: 'utf8', timeout: 60000 }).trim();
    const put = (file: string, text: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'Scene'); git('config', 'user.email', 'scene@invalid');
    requiredSceneFixture(repo, put);
    put('package.json', '{"name":"one-main"}'); put('main-marker', 'base'); put('src/shared.test.ts', '// existing test modified by two PRs\n'); git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    const ownTests = [['src/shared.test.ts'], ['src/shared.test.ts'], ['src/three.test.ts'], ['src/four.test.ts'], []];
    const ownScenes = [[], [], [], ['judge/shared'], ['judge/shared', 'judge/five']];
    const heads = ownTests.map((tests, i) => {
      git('checkout', '-q', '--detach', base);
      put(`pr-${i}`, String(i)); for (const f of tests) put(f, `// old PR ${i}\n`);
      // A file removed from main must not enter the union.
      if (i === 0) put('src/gone.test.ts', '// removed on main\n');
      git('add', '.'); git('commit', '-qm', `PR ${i + 1}`); return git('rev-parse', 'HEAD');
    });
    git('checkout', '-q', '--detach', base);
    for (const file of ['src/shared.test.ts', 'src/three.test.ts', 'src/four.test.ts']) put(file, '// main version\n');
    put('main-marker', 'main'); put('pr-0', 'landed non-test file'); git('add', '.'); git('commit', '-qm', 'measured main');
    const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    // This executable records the actual argv and checkout used by the shipped script, then supplies bounded deterministic answers.
    writeFileSync(join(bin, 'bun'), `#!/usr/bin/env python3
import os,sys,json,subprocess
args=sys.argv[1:]
if args[0] in ['-e','scripts/ratchets/path-required-scenes.ts']: os.execv(${JSON.stringify(process.execPath)}, [${JSON.stringify(process.execPath)}]+args)
if args[0]=='install':
 head=subprocess.check_output([${JSON.stringify(gitBin)},'rev-parse','HEAD'],text=True).strip()
 with open(os.environ['SC_LOG']+'-install','a') as f: f.write(json.dumps({'host':os.environ['SC_HOST'],'head':head,'args':args})+'\\n')
 sys.exit(0)
head=subprocess.check_output([${JSON.stringify(gitBin)},'rev-parse','HEAD'],text=True).strip()
with open(os.environ['SC_LOG'],'a') as f: f.write(json.dumps({'host':os.environ['SC_HOST'],'args':args,'head':head})+'\\n')
target=args[1] if args[0]=='test' else args[3]
mode=os.environ['SC_MODE']; host=os.environ['SC_HOST']; bad=target=='./src/three.test.ts'
if bad and mode=='package': print('Cannot find package missing',file=sys.stderr); sys.exit(1)
if bad and mode=='exit125': sys.exit(125)
if bad and mode=='timeout': sys.exit(124)
if args[0]!='test' and target=='judge/five' and mode=='no-run':
 print(json.dumps({'schema':'simkit-receipt@1','verdict':'red','totals':{'runs':0,'pass':0,'failures':0},'why':['no run was measured']})); sys.exit(1)
if args[0]!='test' and target=='judge/five' and mode=='unknown':
 print(json.dumps({'schema':'simkit-receipt@1','verdict':'unknown','totals':{'pass':1,'failures':0}})); sys.exit(0)
red=bad and (mode=='red' or mode=='disagree' and host=='server-b' or mode=='first-red' and host=='server-a') or mode=='red-shared' and target=='./src/shared.test.ts'
if args[0]!='test': print(json.dumps({'schema':'simkit-receipt@1','verdict':'green','totals':{'pass':1,'failures':0}}))
sys.exit(1 if red else 0)
`, { mode: 0o755 });
    writeFileSync(join(bin, 'git'), `#!/usr/bin/env python3
import os,sys,json
if sys.argv[1] in ['checkout','merge','merge-tree','commit-tree']:
 with open(os.environ['SC_GIT_LOG'],'a') as f: f.write(json.dumps({'host':os.environ['SC_HOST'],'args':sys.argv[1:]})+'\\n')
os.execv(${JSON.stringify(gitBin)}, [${JSON.stringify(gitBin)}]+sys.argv[1:])
`, { mode: 0o755 });
    const receiptInput = { pr: 1526, head: heads[0], measuredOn: main, servers: ['server-a', 'server-b'] };
    for (const [name, changed] of Object.entries({ pr: { pr: undefined }, shortHead: { head: 'abc' }, shortMain: { measuredOn: 'abc' }, serversMissing: { servers: undefined }, sameServers: { servers: ['server-a', 'server-a'] }, emptyServer: { servers: ['server-a', ' '] }, emptyFirstServer: { servers: [' ', 'server-b'] }, thirdServer: { servers: ['a', 'b', 'c'] } })) {
      equal(`E1/reader/${name}/refused`, null, readPregateReceipt(root, {}, JSON.stringify({ ...receiptInput, ...changed })));
    }
    equal('E1/reader/legacy-unchanged', 'short-legacy', readPregateReceipt(root, {}, JSON.stringify({ head: 'short-legacy' }))?.head);
    const kinds = loadJobKinds();
    // Both real receipt-reuse doors must leave a pinned-main ask queued, while legacy asks still close on their old receipt.
    const reuseState = join(root, 'reuse'), reuseStore = liveDeskStore(reuseState), at = 1800000000000;
    const cached = { dir: join(root, 'old-receipt'), mtimeMs: at + 60000, localRaw: true };
    const reuseInput = (pr: string, onMain: boolean) => ({ kind: 'pregate-light', by: 'JUDGE', params: { pr, head: heads[0]!, merged: 'true', ...(onMain ? { on_main: main } : {}) } });
    for (const onMain of [true, false]) {
      const input = reuseInput(onMain ? '101' : '102', onMain), old = submit(reuseStore, kinds, input, at).job;
      reuseStore.write({ ...old, status: 'cancelled' });
      const ask = liveSubmitAsk(reuseStore, kinds, reuseState, input, at + 1000, { find: () => cached, target: { slug: null } });
      equal(`E1/cache/submit-${onMain ? 'main' : 'legacy'}`, onMain ? { answered: false, status: 'queued' } : { answered: true, status: 'done' },
        { answered: !!ask.answered, status: (ask.answered?.job ?? ask.submitted?.job)?.status });
    }
    const legacyQueued = submit(reuseStore, kinds, reuseInput('103', false), at).job;
    const mainQueued = submit(reuseStore, kinds, reuseInput('104', true), at).job;
    let unexpectedLaunches = 0;
    liveDispatch(reuseState, at + 2000, { room: () => [], launch: () => { unexpectedLaunches++; return null; }, sameHead: () => () => cached });
    equal('U1/cache/empty-room-launches', 0, unexpectedLaunches);
    equal('U1/cache/dispatch-main-queued', 'queued', reuseStore.read(mainQueued.key)?.status);
    equal('U1/cache/dispatch-legacy-answered', { status: 'done', rc: 0 }, { status: reuseStore.read(legacyQueued.key)?.status, rc: reuseStore.read(legacyQueued.key)?.result?.rc });
    const runner: GateRemoteRunner = {
      local(_cmd, args) { if (args[0] === 'push') return { rc: 0, stdout: '', stderr: '' }; const r = spawnSync(gitBin, args, { cwd: repo, encoding: 'utf8', timeout: 60000 }); return { rc: r.status, stdout: r.stdout, stderr: r.stderr }; },
      ssh() { throw new Error('pull scene must never use ssh'); },
    };
    for (const mode of ['green', 'red', 'red-shared', 'disagree', 'first-red', 'package', 'exit125', 'memory-box', 'timeout', 'no-run', 'unknown', 'empty']) {
      try {
        const state = join(root, mode), store = liveDeskStore(state), log = join(state, 'calls'), gitLog = join(state, 'git-calls');
        const ask = (pr: string, head: string, more: Record<string, string>) => submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr, head, merged: 'true', ...more } }, 1800000000000).job.key;
        const keys = heads.map((head, i) => ask(String(i + 1), head, { on_main: main, scenes: mode === 'empty' && i === 4 ? '' : ownScenes[i]!.join(',') }));
        const foreign = ask('8', base, { on_main: base }), legacy = ask('9', heads[4]!, {});
        const step = (key = keys[0]!) => runJobOnce(state, key, Date.now, { pregateBoundary: { runner, seatState: state, pull: true }, onPregateLightDone() {} });
        const run = async (host: string, key = keys[0]!) => {
          const j = store.read(key)!; store.write({ ...j, status: 'running', host, startedAt: new Date().toISOString() });
          step(key); const launched = store.read(j.key)!;
          const envelope = launched.remoteRun && readPullEnvelope(state, launched.remoteRun.id);
          if (!envelope) return false;
          if (key === keys[0]) equal(`E1/${mode}/${host}/only-same-main-riders`, mode === 'empty' && host === 'server-b' ? ['2', '3', '4'] : ['2', '3', '4', '5'], launched.riders?.map(r => r.pr).sort());
          // Execute the exact workload command from the shipped remote envelope. The remote checkout/transport is replaced here.
          const command = /ELANOUS_STATE_DIR="\$W\/state" ELANOUS_GATE_REMOTE_CHILD=1 [\s\S]*? <\/dev\/null/u.exec(envelope.script)?.[0];
          if (!command) throw new Error('shipped envelope contains no workload command');
          const work = spawnSync('sh', ['-c', command], { cwd: repo, encoding: 'utf8', timeout: 60000,
            env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, W: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', SC_MODE: mode, SC_HOST: host, SC_LOG: log, SC_GIT_LOG: gitLog } });
          const uploaded = acceptPullReceipt(state, makePullReceiptUpload(envelope, mode === 'memory-box' ? { rc: 125, stdout: work.stdout, stderr: 'CHECK_BOX_MEMORY scene trip exceeded its box\n', ms: 1 } : { rc: 0, stdout: work.stdout, stderr: work.stderr + `\n__GATE_REMOTE_RC=${work.status ?? 125}\n`, ms: 1 }));
          equal(`U1/${mode}/real-upload`, true, uploaded.ok);
          if (mode === 'green' && host === 'server-a' && key === keys[0]) {
            // Hold the second rider's real desk lock so the collector stops after recording the first.
            const riders = launched.riders!;
            const lock = join(store.root, 'locks', `${riders[1]!.key}.lock`);
            writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' });
            const module = new URL('../../../kit/gate-desk/live.ts', import.meta.url).href;
            const script = `import { runJobOnce } from ${JSON.stringify(module)};\nconst runner = { local() { throw Error('unexpected local call'); }, ssh() { throw Error('unexpected ssh call'); } };\nrunJobOnce(${JSON.stringify(state)}, ${JSON.stringify(key)}, Date.now, { pregateBoundary: { runner, seatState: ${JSON.stringify(state)}, pull: true }, onPregateLightDone() {} });`;
            const collector = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
            const closed = new Promise<void>(resolve => collector.once('close', () => resolve()));
            try {
              const until = Date.now() + 8000;
              while (Date.now() < until && !(store.read(riders[0]!.key) as any)?.mainMeasurements?.length && collector.exitCode === null) await new Promise(resolve => setTimeout(resolve, 10));
              equal('C1/recovery/first-rider-recorded-before-cut', 1, (store.read(riders[0]!.key) as any)?.mainMeasurements?.length ?? 0);
              equal('C1/recovery/leader-running-before-cut', 'running', store.read(key)?.status);
            } finally {
              if (collector.exitCode === null) collector.kill('SIGKILL');
              await closed;
              unlinkSync(lock);
            }
            equal('C1/recovery/second-rider-not-recorded-before-replay', 0, (store.read(riders[1]!.key) as any)?.mainMeasurements?.length ?? 0);
          }
          step(key); return true;
        };
        equal(`U1/${mode}/real-launch`, true, await run('server-a'));
        const first = keys.map(k => store.read(k)!);
        const firstEvents = readFileSync(join(store.root, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(event => event.ev === 'main-first-result');
        if (mode === 'green') equal('C1/recovery/leader-recorded-last', { count: 5, leaderLast: true }, { count: firstEvents.length, leaderLast: firstEvents.at(-1)?.key === keys[0] });
        equal(`C1/${mode}/first-no-lane-receipts`, [false, false, false, false, false], heads.map((h, i) => ['PREGATE-GREEN', 'PREGATE-RED'].some(lane => existsSync(join(pregateLaneDir(lane as 'PREGATE-GREEN' | 'PREGATE-RED', state), `${i + 1}-${h.slice(0, 12)}-server-a`, 'receipt.json')))));
        equal(`C1/${mode}/first-no-receipts`, [false, false, false, false, false], first.map(j => !!j.result?.receiptPath));
        equal(`C1/${mode}/first-requeued`, ['queued', 'queued', 'queued', 'queued', mode === 'empty' ? 'done' : 'queued'], first.map(j => j.status));
        equal(`C1/${mode}/first-host-kept`, ['server-a', 'server-a', 'server-a', 'server-a', 'server-a'], first.map(j => (j as any).mainMeasurements?.[0]?.host));
        equal(`C1/${mode}/avoid-first-server`, [true, true, true, true], first.slice(0, 4).map(j => j.params.avoid_hosts?.split(',').includes('server-a')));
        equal(`E1/${mode}/same-server-refused`, false, await run('server-a'));
        equal(`U1/${mode}/second-real-launch`, true, await run('server-b'));
        if (mode === 'red' || mode === 'disagree') {
          const third = store.read(keys[2]!)!;
          equal(`E1/${mode}/two-server-verdicts`, mode === 'red' ? ['red', 'red'] : ['green', 'red'], (third as any).mainMeasurements?.map((m: any) => m.verdict));
          equal(`E1/${mode}/no-green-receipt-from-shared-trip`, false, !!third.result?.receiptPath);
        }
        const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
        for (const host of ['server-a', 'server-b']) {
          const got = calls.filter(c => c.host === host);
          const installations = existsSync(log + '-install') ? readFileSync(log + '-install', 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(c => c.host === host) : [];
          equal(`C1/${mode}/${host}/main-dependencies`, [{ host, head: main, args: ['install', '--frozen-lockfile'] }], installations);
          const namedScenes = mode === 'empty' ? ['judge/shared'] : ['judge/five', 'judge/shared'];
          equal(`C1/${mode}/${host}/each-file-once`, ['./src/four.test.ts', './src/shared.test.ts', './src/three.test.ts'], got.filter(c => c.args[0] === 'test').map(c => c.args[1]).sort());
          equal(`C1/${mode}/${host}/each-scene-once`, namedScenes, got.filter(c => c.args[0] !== 'test').map(c => c.args[3]).sort());
          equal(`C1/${mode}/${host}/test-timeout`, [60000, 60000, 60000], got.filter(c => c.args[0] === 'test').map(c => Number(c.args[c.args.indexOf('--timeout') + 1])));
          equal(`C1/${mode}/${host}/main-only`, Array(got.length).fill(main), got.map(c => c.head));
          const gitCalls = existsSync(gitLog) ? readFileSync(gitLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(c => c.host === host) : [];
          equal(`C1/${mode}/${host}/checkout-once`, [['checkout', '-q', '--detach', main]], gitCalls.map(c => c.args));
        }
        for (let i = 0; i < keys.length; i++) {
          const j = store.read(keys[i]!)!;
          const denied = mode === 'memory-box' || i < 2 && mode === 'red-shared' || i === 2 && ['red', 'disagree', 'first-red', 'package', 'exit125', 'timeout'].includes(mode) || i === 4 && ['no-run', 'unknown', 'empty'].includes(mode);
          const path = join(pregateLaneDir('PREGATE-GREEN', state), `${i + 1}-${heads[i]!.slice(0, 12)}-server-b`);
          equal(`E1/${mode}/PR${i + 1}/green-receipt`, !denied, existsSync(join(path, 'receipt.json')));
          if (!denied && existsSync(join(path, 'receipt.json'))) {
            const r = JSON.parse(readFileSync(join(path, 'receipt.json'), 'utf8'));
            equal(`C1/${mode}/PR${i + 1}/own-fields`, { pr: i + 1, head: heads[i], measuredOn: main, servers: ['server-a', 'server-b'], tests: ownTests[i], scenes: ownScenes[i] }, { pr: r.pr, head: r.head, measuredOn: r.measuredOn, servers: r.servers, tests: r.tests, scenes: r.scenes });
            equal(`U1/${mode}/PR${i + 1}/reader`, heads[i], readPregateReceipt(path, { expectedPr: i + 1 })?.head);
          }
          equal(`C1/${mode}/PR${i + 1}/exactly-two-measurements`, mode === 'empty' && i === 4 ? 1 : 2, (j as any).mainMeasurements?.length);
          equal(`C1/${mode}/PR${i + 1}/first-scope-kept`, { head: heads[i], measuredOn: main, tests: mode === 'memory-box' ? [] : ownTests[i], scenes: mode === 'memory-box' || mode === 'empty' && i === 4 ? [] : ownScenes[i] },
            { head: (j as any).mainMeasurements?.[0]?.head, measuredOn: (j as any).mainMeasurements?.[0]?.measuredOn, tests: (j as any).mainMeasurements?.[0]?.tests, scenes: (j as any).mainMeasurements?.[0]?.scenes });
          const verdicts = (j as any).mainMeasurements?.map((m: any) => m.verdict);
          if (mode === 'memory-box') equal(`E1/memory-box/PR${i + 1}/not-measured`, ['unmeasured', 'unmeasured'], verdicts);
          if (i === 2 && ['package', 'exit125', 'timeout'].includes(mode)) equal(`E1/${mode}/not-measured`, ['unmeasured', 'unmeasured'], verdicts);
          if (i === 4 && (mode === 'no-run' || mode === 'unknown')) equal(`E1/${mode}/not-measured`, ['unmeasured', 'unmeasured'], verdicts);
          equal(`E1/${mode}/PR${i + 1}/no-red-receipt`, false, existsSync(join(pregateLaneDir('PREGATE-RED', state), `${i + 1}-${heads[i]!.slice(0, 12)}-server-b`, 'receipt.json')));
        }
        equal(`C1/${mode}/exact-green-count`, mode === 'green' ? 5 : mode === 'memory-box' ? 0 : mode === 'red-shared' ? 3 : 4, existsSync(pregateLaneDir('PREGATE-GREEN', state)) ? readdirSync(pregateLaneDir('PREGATE-GREEN', state)).length : 0);
        equal(`E1/${mode}/other-commit-waits`, 'queued', store.read(foreign)?.status);
        equal(`E1/${mode}/legacy-waits`, 'queued', store.read(legacy)?.status);
        if (mode === 'green') {
          git('checkout', '-q', '--detach', heads[4]!);
          equal('E1/legacy/real-launch', true, await run('server-a', legacy));
          const old = store.read(legacy)!;
          const receipt = old.result?.receiptPath ? JSON.parse(readFileSync(old.result.receiptPath, 'utf8')) : {};
          equal('E1/legacy/single-server-receipt', { status: 'done', rc: 0, head: heads[4], grade: 'L0', focused: [], measuredOn: undefined, servers: undefined, observations: undefined },
            { status: old.status, rc: old.result?.rc, head: receipt.head, grade: receipt.grade, focused: receipt.focused, measuredOn: receipt.measuredOn, servers: receipt.servers, observations: (old as any).mainMeasurements });
        }
        if (mode === 'empty') equal('E1/empty/closed-without-receipt', { status: 'done', rc: null, receipt: false }, { status: store.read(keys[4]!)?.status, rc: store.read(keys[4]!)?.result?.rc, receipt: !!store.read(keys[4]!)?.result?.receiptPath });
        if (mode === 'empty') equal('E1/empty/reason', true, store.read(keys[4]!)?.result?.why?.includes('no test file or named scene'));
      } catch (e) { failures.push(`U1/${mode}: expected shipped path to finish, observed ${String(e).replace(/[\r\n]/gu, ' ')}`); }
    }
    ctx.recorder.event('one-main', { failures });
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
