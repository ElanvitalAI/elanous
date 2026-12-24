// MAIN-LOG-FITS — 12-23 12:03-13:05: two weeks of main's log had grown past 1 MB, the read failed, and the conductor held all 281 queued goals
// and every new cell (3 launches in an hour). Fake device = a git repository with one commit of over 3 MB, the fleet's ports and one board.
// Real code = mainLogNames, nodeRead, nodePlace, observeAxes and the real policies.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadCellBusyPolicy } from '../../../kit/cell-busy/index.js';
import { loadCellDoorPolicy, planCellNew } from '../../../kit/cell-door/index.js';
import { observeAxes } from '../../../kit/director-catch/axes.js';
import { invalidateOpenPrSnapshot, snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveMainSubjectsRead, mainLogNames, openPrList, runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';
import { goal, world } from './fleet-place-in-two-minutes.js';

const ROOM = 1024 * 1024;   // what a read without its own limit gets
const board = (ids: string[]) => ids.map(id => {
  const plan = planCellNew({ id, claims: ['Works'], edges: ['Handles empty'], world: 'supervisors' }, loadCellDoorPolicy());
  return { id, title: id, status: 'yellow', priority: 'P1', dispatchKind: 'code', doneCriterion: plan.doneCriterion, contract: plan.contract };
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-LOG-FITS',
  title: 'a main log of over 3 MB does not empty the queue, and an unread one keeps back only new cells',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'); mkdirSync(repo, { recursive: true });
    const git = (...a: string[]) => { const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', maxBuffer: 16 * ROOM }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'message'), `[OP] A landed change (LANDED-CELL) (#7)\n\n${'words of a long report\n'.repeat(140_000)}Also closes BODY-CELL\n`);
    git('-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '--cleanup=verbatim', '-F', 'message');
    assert(git('log', '--format=%s%n%b').length > 3 * ROOM, 'the stand-in log is too short');

    // C1 · the names fit where the whole text does not, and they still name what landed
    const names = mainLogNames(repo, '2000-01-01', 20_000, ROOM, 'main');
    if (typeof names !== 'string') throw Error(names.unread);
    assert.deepEqual(names.trim().split('\n'), ['BODY-CELL', 'LANDED-CELL']);

    const make = (name: string, read: () => ReturnType<NonNullable<ConductorPorts['boardDedup']>>) => {
      const w = world(ctx.universeRoot, name, { goals: ['G-WAITS', 'G-LANDED', 'G-OPEN'].map(id => goal(id, 'verified')), batches: [] });
      const items = board(['NEW-CELL', 'LANDED-CELL', 'BODY-CELL']);
      const deps = (run: string, min: number) => {
        const d = w.d(run, min);
        Object.assign(d.ports, { boards: () => ['0.4.24'], boardList: () => items, boardSet: () => true, boardDedup: read,
          resourceRoom: (_: string, inflight: number) => ({ cap: 12, left: Math.max(0, 12 - inflight), slots: 12 }),
          mainSubjectsRead: () => ['[OP] done elsewhere (G-LANDED) (#8)'], openPrs: () => [{ number: 9, title: '[OP] at work (G-OPEN)', state: 'OPEN', updatedAt: d.now.toISOString() }] });
        return { ...d, cellBusy: loadCellBusyPolicy() };
      };
      const said = () => JSON.parse(readFileSync(join(w.dir, 'candidates.json'), 'utf8')) as { candidates: { id: string }[]; dedupUnread?: { why: string; reads: number } };
      return { ...w, deps, said };
    };
    const alarms = (root: string) => {
      const lines: string[] = [];
      observeAxes(root, Date.now(), null, null, key => opsNumber(`director-catch.yaml#${key}`, root), (line, _, evidence) => { if (line === 'Main log unreadable') lines.push(evidence); }, []);
      return lines;
    };

    // C2 · the long log is read: a new cell is offered, the two that landed are not
    const a = make('long', () => ({ mainLog: names, openPrCells: new Set() }));
    await runConductorNode('read', a.deps('main', 0));
    assert.deepEqual(a.said().candidates.map(c => c.id), ['NEW-CELL']);
    assert.equal(a.said().dedupUnread, undefined);

    // C3 · the read fails: no new cell is offered, the queued goal is placed, the landed one and the one with an open PR are not
    const lost = mainLogNames(repo, '2000-01-01', 20_000, 8, 'main');
    if (typeof lost === 'string') throw Error('a read past its limit was believed');
    assert(lost.unread.includes('ENOBUFS'), lost.unread);
    assert(typeof mainLogNames(repo, '2000-01-01', 20_000, ROOM, 'no-such-ref') !== 'string', 'a git that failed was read as an empty log');
    const b = make('unread', () => lost), root = join(ctx.universeRoot, 'unread');
    await runConductorNode('read', b.deps('main', 0));
    assert.deepEqual(b.said().candidates, []);
    assert.equal(b.events('main-log-unread').length, 1);
    assert(String(b.events('main-log-unread')[0]!.why).includes('ENOBUFS'), 'the cause is not on record');
    assert.deepEqual(alarms(root), [], 'one failed read rang');
    for (const node of ['route', 'verify', 'execution', 'place'] as const) await runConductorNode(node, b.deps('main', 0));
    assert.deepEqual(b.seen.launched, ['h1:G-WAITS'], JSON.stringify(b.goals()));

    // C4 · twice in a row: the watch says it with the cause · a good read ends it
    await runConductorNode('report', b.deps('main', 1));
    await runConductorNode('read', b.deps('next', 2));
    const rang = alarms(root);
    assert(rang.length === 1 && rang[0]!.includes('ENOBUFS') && rang[0]!.includes('2 reads'), JSON.stringify(rang));
    await runConductorNode('report', b.deps('next', 3));
    const good = b.deps('good', 4); good.ports.boardDedup = () => ({ mainLog: names, openPrCells: new Set() });
    await runConductorNode('read', good);
    assert.equal(b.said().dedupUnread, undefined);
    assert.deepEqual(alarms(root), []);

    // C6 · 12-24 04:38: the subjects of 10,000 landings had passed 1 MB as well, so every cell that follows a landed one was kept back.
    // A cell whose predecessor is on main is offered, and one whose predecessor is not stays back.
    writeFileSync(join(repo, 'message'), `[OP] ${'a long subject '.repeat(100_000)}(FIRST-CELL) (#8)\n`);
    git('-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-F', 'message');
    git('update-ref', 'refs/remotes/origin/main', 'main');
    const f = make('follows', () => ({ mainLog: names, openPrCells: new Set() })), d = f.deps('main', 0);
    const [first, second, third, fourth] = board(['FIRST-CELL', 'SECOND-CELL', 'THIRD-CELL', 'FOURTH-CELL']);
    Object.assign(d.ports, { mainSubjectsRead: (n: number) => liveMainSubjectsRead(repo, d.policy, n), boardList: () => [
      { ...first!, status: 'green-wait' }, { ...second!, predecessors: ['FIRST-CELL'] }, { ...third!, status: 'green-wait' }, { ...fourth!, predecessors: ['THIRD-CELL'] }] });
    await runConductorNode('read', d);
    assert.deepEqual(f.said().candidates.map(c => c.id), ['SECOND-CELL']);

    // C5 · a landing drops the shared list: the cells are still judged by the list of a moment ago, and by none that is too old
    const hq = join(ctx.universeRoot, 'hq'), target = { slug: null, cwd: process.cwd() }, file = snapshotPath(hq, target);
    const listed = (fetchedAt: number) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify({ v: 1, slug: null, fetchedAt, prs: [{ number: 9, headRefOid: 'a'.repeat(40), title: '[OP] at work (G-OPEN)' }] })); };
    assert.equal(openPrList(hq), null, 'a list that never was is believed');
    listed(Date.now()); invalidateOpenPrSnapshot(hq, target);
    assert(!existsSync(file), 'the next refresh would not run');
    assert.deepEqual(openPrList(hq)?.prs.map(p => p.number), [9]);
    listed(Date.now() - 3 * 3_600_000); invalidateOpenPrSnapshot(hq, target);
    assert.equal(openPrList(hq), null, 'a list of three hours ago is believed');
    ctx.recorder.event('main-log', { bytes: names.length, placed: b.seen.launched, rang });
    return { ok: true };
  },
}];
