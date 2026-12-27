// HELD-WORK-DOES-NOT-RIDE-ALONG: real git, the real merge door and the real holds; only the checks are made up (the bundle fixture).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { carriedHere } from '../../../land-graph/train/live.js';
import { assert, fixture } from './BUNDLE-live-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'HELD-WORK-DOES-NOT-RIDE-ALONG', title: 'A pull request that brings the commits of a held one waits with it', async run(ctx) {
  try {
    const f = fixture(join(ctx.universeRoot, `${ctx.engine}-carry`), 3), git = f.git;
    const commit = (from: string, file: string): string => {
      git('checkout', '-q', '--detach', from); writeFileSync(join(f.repo, file), `${file} ${from}\n`); git('add', file); git('commit', '-qm', file);
      return git('rev-parse', 'HEAD');
    };
    const pull = (pr: number, head: string, files: string[]) => { git('update-ref', `refs/pull/${pr}/head`, head); return { number: pr, headRefOid: head, changedFiles: files.length, files: files.map(path => ({ path })) }; };
    // #3 is held. Car 5 was built on top of it; the held #20 was built on top of car 6; car 7 only changes the same file as the held #21.
    const held = commit(f.main, 'plain-5.txt'), onTop = commit(held, 'five.txt'), above = commit(f.cars[5]!.head, 'more-6.txt'), beside = commit(f.main, 'plain-7.txt');
    const open = [pull(3, held, ['plain-5.txt']), pull(20, above, ['plain-6.txt', 'more-6.txt']), pull(21, beside, ['plain-7.txt'])];
    git('update-ref', 'refs/pull/5/head', onTop); git('checkout', '-q', 'worker');
    const cars = f.cars.filter(c => c.pr !== 3).map(c => c.pr === 5 ? { ...c, head: onTop, files: ['plain-5.txt', 'five.txt'] } : c);
    // the made-up check of car 5, for the head it has now
    const key = 'cheap-check-5', at = new Date().toISOString(), receiptPath = join(f.root, `${key}.json`);
    writeFileSync(receiptPath, JSON.stringify({ key, attempt: 1, head: onTop, main: f.main, rc: 0, verdict: 'GREEN', failures: [] }));
    liveDeskStore(f.stateRoot).write({ key, kind: 'cheap-check', status: 'done', params: { pr: '5', head: onTop, main: f.main }, attempt: 1, queuedAt: at, updatedAt: at, endedAt: at, result: { rc: 0, receiptPath } } as never);
    const file = snapshotPath(f.stateRoot, { slug: `${ctx.engine}-carry/repo`, cwd: f.repo });
    mkdirSync(dirname(file), { recursive: true }); mkdirSync(join(f.stateRoot, 'land-graph'), { recursive: true });
    const list = (path: string, prs: object[]) => writeFileSync(path, JSON.stringify({ v: 1, slug: null, fetchedAt: Date.now(), prs }));
    const holds = (rows: object) => writeFileSync(join(f.stateRoot, 'land-graph/holds.json'), JSON.stringify(rows));
    const hold = { by: 'DIRECTOR', reason: 'read first', at: '2026-12-25T00:00:00Z' };
    // A landing dropped the list a moment ago: its last copy still answers.
    list(`${file}.dropped`, open); holds({ 3: hold, 20: hold, 21: hold });
    const ask = (pr: number) => carriedHere(f, pr, cars.find(c => c.pr === pr)!.head);
    assert(ask(5)?.includes('#3') && ask(5)!.includes('read first'), `the one on top is named: ${ask(5)}`);
    assert(ask(6) === null && ask(7) === null && ask(8) === null, `the others are free: ${ask(6)} ${ask(7)} ${ask(8)}`);
    const r = await f.run(cars);
    assert(!f.merged().includes(5) && f.merged().includes(6) && f.merged().includes(7), `landed: ${f.merged()}`);
    assert(r.sentBack.some(x => x.pr === 5 && x.why.includes('#3')), `said why: ${JSON.stringify(r.sentBack)}`);
    // The held one is let go: the one on top is free as well.
    holds({ 20: hold, 21: hold });
    assert(ask(5) === null, `free after the release: ${ask(5)}`);
    // #12 (held) and #14 stand side by side on #10, which landed as one squashed commit: its own commits are not on main. #14 brings nothing of #12.
    const base = commit(f.main, 'under.txt'), side = commit(base, 'side.txt'), other = commit(base, 'other.txt'), deeper = commit(side, 'deeper.txt');
    git('checkout', '-q', 'worker');
    list(file, [pull(12, side, ['under.txt', 'side.txt'])]); holds({ 12: hold });
    const on = (head: string, holders: readonly number[] | null) => carriedHere(f, 14, head, ['under.txt', 'other.txt'], () => holders);
    assert(on(other, [10, 12, 14]) === null, `side by side: ${on(other, [10, 12, 14])}`);
    assert(on(deeper, [10, 12, 14])?.includes('#12') === true, `on top of the held one: ${on(deeper, [10, 12, 14])}`);
    // The shared commit is the held one's own, a younger one brings it along too, or nobody answers: it waits.
    assert(on(other, [12, 14])?.includes('#12') === true && on(other, [12, 13, 14])?.includes('#12') === true, `the held one's own: ${on(other, [12, 13, 14])}`);
    assert(on(other, null)?.startsWith('cannot tell') === true, `no answer: ${on(other, null)}`);
    // The one below is held as well.
    list(file, [pull(12, side, ['under.txt', 'side.txt']), pull(10, base, ['under.txt'])]); holds({ 10: hold, 12: hold });
    assert(on(other, [10, 12, 14])?.includes('#1') === true, `the lower one is held: ${on(other, [10, 12, 14])}`);
    // A held head that git cannot read: not landed on a guess.
    list(file, [{ ...open[0], number: 30, headRefOid: 'f'.repeat(40) }]); holds({ 30: hold });
    assert(ask(5)?.startsWith('cannot tell'), `an unread held head: ${ask(5)}`);
    // An active hold absent from the snapshot must still be discovered.
    list(file, []); holds({ 3: hold });
    assert(ask(5)?.includes('#3'), `a held PR omitted from the snapshot: ${ask(5)}`);
    return { ok: true };
  } catch (e) { return simWorldFailure(String(e)); }
} }];
