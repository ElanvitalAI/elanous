// LANDED-RECEIPTS-RIDE-TOGETHER — 12-23: 270 landed cells waited for a receipt. Each receipt held a slot for 328 s while its tests ran 9 s.
// Real: the desk's store, its launch, poll and dispatch pass, the script it sends, git over a small repository, the receipt files. Replaced:
// the ssh trip and the checkout around the script (it runs here, in one clone), and the type checker (always passes).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { indexPregateReceiptDirs } from '../../../kit/receipt/index.js';
import { liveDeskStore, liveDispatch, liveSameHeadGreen, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-LANDED-RECEIPTS-RIDE-TOGETHER-NO-RED-RECEIPT',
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
    const until = Date.now() + 90_000;
    while (done?.status === 'running' && Date.now() < until) { await Bun.sleep(300); pass(); done = step(); }

    // Inspect both real receipt lanes, not the queued job's result field.
    const redReceipts = ['PREGATE-GREEN', 'PREGATE-RED'].flatMap(lane => indexPregateReceiptDirs(root, lane as 'PREGATE-GREEN' | 'PREGATE-RED').get(3) ?? []).map(dir => join(dir, 'receipt.json')).filter(existsSync);
    ctx.recorder.event('broken-receipts', { receipts: redReceipts });
    if (redReceipts.length) return simWorldFailure('E1.5 red rider received a receipt: ' + JSON.stringify(redReceipts));
    if (!store.read(key.broken)?.rodeRed) return simWorldFailure('E1.5 broken rider was not observed red');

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
    const green = (name: 'one' | 'two' | 'four') => { const g = got[name]; return g.status === 'done' && g.rc === 0 && g.head === head[name] && g.receipt === 'LIGHT_PASS_NOT_FULL_GATE' && g.tests?.join() === `src/${name}.test.ts`; };
    const waits = (name: 'broken' | 'open') => got[name].status === 'queued' && got[name].rc === null;
    // the red one, the one that asked for its own run and the open PR all keep their place in the line
    return trips === 3 && carried.join() === '4,0' && next === 'late' && green('one') && green('two') && green('four') && got.notes.status === 'done' && got.notes.rc === 0 && got.notes.head === notes && waits('broken') && waits('open') ? { ok: true } : simWorldFailure(JSON.stringify(got));
  },
}];
