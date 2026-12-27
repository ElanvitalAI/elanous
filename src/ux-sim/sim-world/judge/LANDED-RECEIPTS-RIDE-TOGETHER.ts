// LANDED-RECEIPTS-RIDE-TOGETHER — 12-23: 270 landed cells waited for a receipt. Each receipt held a slot for 328 s while its tests ran 9 s.
// Real: the desk's store, its launch, poll and dispatch pass, the script it sends, git over a small repository, the receipt files. Replaced:
// the ssh trip and the checkout around the script (it runs here, in one clone), and the type checker (always passes).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, liveSameHeadGreen, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDED-RECEIPTS-RIDE-TOGETHER',
  title: 'Landed PRs that wait for a receipt share one trip, each tested at its own head',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'desk-')), repo = join(root, 'repo');
    mkdirSync(repo);
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    put('package.json', JSON.stringify({ name: 'small' })); put('.gitignore', 'left-behind\n'); put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n');
    git('add', '-A'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', base);
    // Every PR's test reads the state folder it was given: a second PR in the same folder would find the first one's file.
    const landed = (name: string, passes: boolean) => {
      git('checkout', '-q', '--detach', base);
      put(`src/${name}.ts`, `export const ${name} = ${passes};\n`);
      put(`src/${name}.test.ts`, `import { existsSync, mkdirSync, writeFileSync } from 'node:fs';\nimport { join } from 'node:path';\nimport { test, expect } from 'bun:test';\nimport { ${name} } from './${name}.js';
test('${name}', () => { const d = process.env.ELANOUS_STATE_DIR!; mkdirSync(d, { recursive: true }); expect(existsSync(join(d, 'used'))).toBe(false); writeFileSync(join(d, 'used'), ''); expect(${name}).toBe(true); });\n`);
      git('add', '-A'); git('commit', '-qm', name); return git('rev-parse', 'HEAD');
    };
    // A landed PR that no test covers: its receipt is green and has no test output beside it.
    git('checkout', '-q', '--detach', base); put('notes.md', 'A note.\n'); git('add', '-A'); git('commit', '-qm', 'notes'); const notes = git('rev-parse', 'HEAD');
    const head = { notes, one: landed('one', true), two: landed('two', true), broken: landed('broken', false), four: landed('four', true), again: landed('again', true), open: landed('open', true), alone: landed('alone', true), late: landed('late', true) };
    git('checkout', '-q', '--detach', base);

    const store = liveDeskStore(root), kinds = loadJobKinds();
    const ask = (pr: string, h: string, more: Record<string, string> = { merged: 'true' }) => submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr, head: h, ...more } }, Date.now() - 60_000).job.key;
    const key = { one: ask('1', head.one), two: ask('2', head.two), broken: ask('3', head.broken), four: ask('4', head.four), again: ask('5', head.again, { merged: 'true', regate: 'measure this one alone' }), open: ask('6', head.open, {}), notes: ask('9', head.notes) };

    let trips = 0;
    const runner: GateRemoteRunner = {
      local: (_cmd, args) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); return { rc: args[0] === 'push' ? 0 : r.status, stdout: r.stdout, stderr: r.stderr }; },
      ssh(_host, script, timeout) {
        if (script.includes('cat > run <<')) {
          trips++;
          const command = /ELANOUS_STATE_DIR="\$W\/state" ELANOUS_GATE_REMOTE_CHILD=1 [\s\S]*? <\/dev\/null\nrc=\$\?/u.exec(script)?.[0];
          if (!command) throw new Error('the script the desk sends has another shape');
          const work = `W="$HOME/trip-${trips}"; mkdir -p "$W/state"; git clone -q --shared "${repo}" "$W/t"; cd "$W/t"; git update-ref refs/remotes/origin/main ${base}; git checkout -q --detach ${[head.one, head.alone, head.again][trips - 1]}\n${command}\nprintf '\\n__GATE_REMOTE_RC=%s\\n' "$rc" >&2`;
          script = script.replace(/(<<'END_[a-f0-9]+' .+\n)[\s\S]*?(\nEND_[a-f0-9]+\n)/u, (_, start: string, end: string) => start + work + end);
        }
        const r = spawnSync('sh', ['-s'], { input: script, timeout, cwd: root, env: { ...process.env, HOME: root, ELANOUS_GATE_RUNS_DIR: join(root, 'runs') }, encoding: 'utf8' });
        return { rc: r.status, stdout: r.stdout, stderr: r.stderr, ...(r.error ? { error: String(r.error) } : {}) };
      },
    };
    // Another landed receipt starts in the same pass: one trip carries riders at a time, so it travels alone.
    const alone = ask('7', head.alone); const other = store.read(alone)!;
    store.write({ ...other, status: 'running', host: hostname(), startedAt: new Date().toISOString() });
    const first = store.read(key.one)!;
    store.write({ ...first, status: 'running', host: hostname(), startedAt: new Date().toISOString() });
    const step = () => runJobOnce(root, key.one, Date.now, { expectedAttempt: 1, pregateBoundary: { runner, seatState: root, pull: false }, onPregateLightDone: () => {} });
    const pass = () => liveDispatch(root, Date.now(), { room: () => [], launch: () => process.pid, sameHead: () => liveSameHeadGreen({ seatState: root }) });
    let done = step();
    // asked while the first trip is out: a second trip may not take it along, the next one does
    const late = ask('8', head.late);
    runJobOnce(root, alone, Date.now, { expectedAttempt: 1, pregateBoundary: { runner, seatState: root, pull: false }, onPregateLightDone: () => {} });
    const carried = [key.one, alone].map(k => store.read(k)!.riders?.length ?? 0);
    const ridden = (store.read(key.one)!.riders ?? []).map(r => String(r.pr));
    const until = Date.now() + 90_000;
    while (done?.status === 'running' && Date.now() < until) { await Bun.sleep(300); pass(); done = step(); }

    // The next trip starts before the desk has made another pass. It takes only the one that asked since: a rider that has its receipt would
    // be measured twice, and a red one would take a seat again on each trip.
    store.write({ ...store.read(key.again)!, status: 'running', host: hostname(), startedAt: new Date().toISOString() });
    runJobOnce(root, key.again, Date.now, { expectedAttempt: 1, pregateBoundary: { runner, seatState: root, pull: false }, onPregateLightDone: () => {} });
    const next = store.read(key.again)!.riders?.map(r => r.key === late ? 'late' : r.pr).join();
    pass();

    const say = (k: string) => {
      const j = store.read(k)!; const path = j.result?.receiptPath;
      const r = path ? JSON.parse(readFileSync(path, 'utf8')) as { head: string; status: string; focused: string[] } : null;
      return { status: j.status, rc: j.result?.rc ?? null, ...(r ? { head: r.head, receipt: r.status, tests: r.focused } : {}) };
    };
    const got = { trips, carried, next, one: say(key.one), two: say(key.two), broken: say(key.broken), four: say(key.four), open: say(key.open), notes: say(key.notes) };
    ctx.recorder.event('desk', got);
    const failures: string[] = [];
    const check = (label: string, expected: unknown, observed: unknown) => {
      if (!Bun.deepEquals(expected, observed)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
    };
    check('C1 receipts carried by the first trip, one after another', 4, carried[0]);
    check('U1 trips that carry others at the same time as the first', 0, carried[1]);
    check('U1 trips sent in all', 3, trips);
    check('C1 PRs carried again by the next trip', 'late', next);
    for (const name of ['one', 'two', 'four'] as const) {
      const g = got[name];
      check(`C1 commit tested for landed PR ${name}`, head[name], g.head ?? null);
      check(`C1 E1 U1 receipt of green landed PR ${name} after the trip`, ['done', 0, 'LIGHT_PASS_NOT_FULL_GATE', `src/${name}.test.ts`], [g.status, g.rc, g.receipt ?? null, g.tests?.join() ?? null]);
    }
    check('C1 receipt of a landed PR without a test', ['done', 0, notes], [got.notes.status, got.notes.rc, got.notes.head ?? null]);
    // the red one, the one that asked for its own run and the open PR all keep their place in the line
    check('E1 place in the line and result of the PR that was red on the trip', ['queued', null], [got.broken.status, got.broken.rc]);
    check('E1 receipt of the PR that was red on the trip', null, got.broken.receipt ?? null);
    check('E1 place in the line and result of the open PR', ['queued', null], [got.open.status, got.open.rc]);
    check('E1 landed PRs that travel with others although one asked for its own run or is still open', [], ridden.filter(pr => pr === '5' || pr === '6'));
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
