// ENDED-HOLDS-COST-NOTHING. S: before a merge the lander asks whether the pull request brings a held one along. C: on 12-26 296 of 775 holds were on pull requests
// that had merged or closed; each was asked for by its own `git ls-remote`, 355 s in all, the question may take 45 s, and no system landing got an answer.
// Real git, the real merge door, the real holds and the real land tick; the remote is made slow, and only the checks and GitHub's states are made up.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { endedHoldsFile, type PrState } from '../../../land-graph/carried-hold.js';
import { readHolds, setHold, tickLand } from '../../../land-graph/land-graph.js';
import { carriedHere } from '../../../land-graph/train/live.js';
import { LandWorld } from '../../land-graph-world.js';
import { assert, fixture } from './BUNDLE-live-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'ENDED-HOLDS-COST-NOTHING', title: 'Holds on merged and closed pull requests do not keep the others from landing', async run(ctx) {
  try {
    const f = fixture(join(ctx.universeRoot, `${ctx.engine}-ended`), 3), git = f.git;
    // Every call to the remote takes 1.2 s and is counted.
    const slow = join(f.root, 'slow-remote.sh'), calls = join(f.root, 'remote-calls');
    writeFileSync(slow, `#!/bin/sh\necho call >> '${calls}'\nsleep 1.2\nexec git-upload-pack "$@"\n`); chmodSync(slow, 0o755);
    git('config', 'remote.origin.uploadpack', slow);
    const asked = () => existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').length : 0;
    // Car 5 stands on top of the held #3, which is open and missing from the open list.
    git('checkout', '-q', '--detach', f.cars[2]!.head); writeFileSync(join(f.repo, 'carrier.txt'), 'carrier\n'); git('add', 'carrier.txt'); git('commit', '-qm', 'carrier');
    const onTop = git('rev-parse', 'HEAD'); git('update-ref', 'refs/pull/5/head', onTop); git('checkout', '-q', 'worker');
    const car5 = { ...f.cars[4]!, head: onTop, files: ['plain-3.txt', 'carrier.txt'] }, car6 = f.cars[5]!;
    const at = new Date().toISOString(), key = 'cheap-check-5', receiptPath = join(f.root, `${key}.json`);
    writeFileSync(receiptPath, JSON.stringify({ key, attempt: 1, head: onTop, main: f.main, rc: 0, verdict: 'GREEN', failures: [] }));
    liveDeskStore(f.stateRoot).write({ key, kind: 'cheap-check', status: 'done', params: { pr: '5', head: onTop, main: f.main }, attempt: 1, queuedAt: at, updatedAt: at, endedAt: at, result: { rc: 0, receiptPath } } as never);
    // 800 holds: #3, 499 open ones in the list, 150 merged, 150 closed.
    const ended = Array.from({ length: 300 }, (_, i) => 1001 + i), open = Array.from({ length: 499 }, (_, i) => 2001 + i);
    const refs = Bun.spawnSync(['git', 'update-ref', '--stdin'], { cwd: f.repo, stdin: Buffer.from(ended.map(n => `update refs/pull/${n}/head ${f.main}\n`).join('')) });
    assert(refs.exitCode === 0, refs.stderr.toString());
    const file = snapshotPath(f.stateRoot, { slug: `${ctx.engine}-ended/repo`, cwd: f.repo });
    mkdirSync(dirname(file), { recursive: true }); mkdirSync(join(f.stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(file, JSON.stringify({ v: 1, slug: null, fetchedAt: Date.now(), prs: open.map(number => ({ number, headRefOid: number.toString(16).padStart(40, '0'), changedFiles: 1, files: [{ path: `other-${number}.txt` }] })) }));
    const hold = { by: 'DIRECTOR', reason: 'read first', at: '2026-12-25T00:00:00Z' };
    writeFileSync(join(f.stateRoot, 'land-graph/holds.json'), JSON.stringify(Object.fromEntries([3, ...ended, ...open].map(n => [n, hold]))));
    let questions = 0;
    const state = (n: number): PrState => n === 3 ? 'OPEN' : n <= 1150 ? 'MERGED' : 'CLOSED';
    const states = (prs: readonly number[]) => { questions++; return new Map(prs.map(n => [n, state(n)] as const)); };
    const ask = (car: typeof car6, answer: Parameters<typeof carriedHere>[5]) => carriedHere(f, car.pr, car.head, car.files, undefined, answer);

    const forget = () => writeFileSync(endedHoldsFile(f.stateRoot), '{}');
    // GitHub gives no states: nothing is taken for ended, and still all heads are read in one call.
    let from = Date.now(), why = ask(car6, () => null);
    assert(why === null, `no states: the clean one is free: ${why}`);
    assert(asked() === 1 && Date.now() - from < 45_000, `no states: ${asked()} remote calls, ${Date.now() - from} ms`);
    why = ask(car5, () => null); assert(why?.includes('#3'), `no states: the one on top waits: ${why}`);
    // A held head that the remote does not show is not guessed about.
    git('update-ref', '-d', 'refs/pull/1300/head');
    why = ask(car6, () => null); assert(why?.includes('cannot tell whether it carries #1300'), `unread: ${why}`);
    forget();
    assert(ask(car6, prs => new Map(prs.filter(n => n !== 1300).map(n => [n, state(n)] as const)))?.includes('#1300') === true, 'a state that is not known is no end');
    // With states only #3 is left to ask for: one question for all, kept on file.
    forget(); const before = asked();
    assert(ask(car6, states) === null && questions === 1 && asked() === before + 1, `states: ${questions} questions, ${asked() - before} remote calls`);
    assert(Object.keys(JSON.parse(readFileSync(endedHoldsFile(f.stateRoot), 'utf8')) as object).length === 301, 'the answers are on file');
    why = ask(car5, states); assert(why?.includes('#3'), `the one on top still waits: ${why}`);
    // The merge door itself, which has only the answers on file.
    from = Date.now();
    const r = await f.run([car5, car6]);
    assert(f.merged().includes(6) && !f.merged().includes(5), `landed: ${f.merged()} · ${JSON.stringify(r.sentBack)}`);
    assert(r.sentBack.some(x => x.pr === 5 && x.why.includes('#3')) && Date.now() - from < 45_000, `the door: ${Date.now() - from} ms ${JSON.stringify(r.sentBack)}`);
    // A closed one is asked about again after ten minutes, a merged one never; opened again, it is compared again.
    const saved = JSON.parse(readFileSync(endedHoldsFile(f.stateRoot), 'utf8')) as Record<string, { state: PrState; until: number }>;
    writeFileSync(endedHoldsFile(f.stateRoot), JSON.stringify(Object.fromEntries(Object.entries(saved).map(([n, row]) => [n, { ...row, until: row.until - 11 * 60_000 }]))));
    let again: readonly number[] = [];
    git('update-ref', 'refs/pull/1200/head', f.cars[7]!.head);
    const on8 = ask({ ...f.cars[7]!, pr: 9000 }, prs => { again = prs; return new Map(prs.map(n => [n, n === 1200 ? 'OPEN' : state(n)] as const)); });
    assert(again.includes(1200) && !again.includes(1001), `asked again: ${again.length}`);
    assert(on8?.includes('#1200') === true, `opened again: ${on8}`);
    assert(ask(car6, () => null)?.includes('#1300') !== true, 'the fresh answer holds without another one');

    // The land tick ends the hold of a landed one. A closed and an open one keep theirs.
    const w = new LandWorld(ctx.seed);
    try {
      w.add({ number: 41, state: 'MERGED' }); w.add({ number: 42, state: 'CLOSED' }); w.add({ number: 43 });
      for (const n of [41, 42, 43]) setHold(w.stateRoot, n, 'read first', 'DIRECTOR', new Date(w.clock));
      const deps = { ...w.deps(), landedOnMain: (n: number) => n === 41 };
      await tickLand({ ...deps, dry: true });
      assert(readHolds(w.stateRoot)['41'], 'a dry tick ends nothing');
      await tickLand(deps);
      const left = Object.keys(readHolds(w.stateRoot)).join();
      assert(left === '42,43', `holds left: ${left}`);
    } finally { w.dispose(); }
    return { ok: true };
  } catch (e) { return simWorldFailure(String(e)); }
} }];
