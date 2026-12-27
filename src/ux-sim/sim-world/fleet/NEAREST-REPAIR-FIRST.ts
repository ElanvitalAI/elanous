// NEAREST-REPAIR-FIRST — 12-26 11:38: 281 repairs of the last 30 hours waited, half of them over 9.3 hours, and 6 ran. The line took the newest red
// first, so 106 pull requests with a clear review and one red check stood behind changes that no review had agreed to.
// Real: the round from the line to the launch, the review files, the size of each change from git, the share of repairs. Synthetic: the pull requests.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runConductorNode, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lightFirst, repairStandingReader } from '../../../kit/fleet-conductor/light-repair.js';
import { repairStage } from '../../../kit/fleet-conductor/repair-stage.js';
import { world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

type Goals = Record<string, Record<string, unknown>>;
const N = [1, 2, 3, 4, 5];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NEAREST-REPAIR-FIRST',
  title: 'Of the waiting repairs the one with a clear review and the smallest change starts first, and new goals keep their part of the places',
  async run({ universeRoot }) {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}\n`).join('');
    // 1 small, a core finding is open · 2 large, clear · 3 small, clear, the longest wait · 4 the newest red, small, clear only at an older head · 5 small, clear, waits less long than 3
    const prs = Object.fromEntries(N.map(n => [n, { branch: `fleet/p${n}`, file: `src/p${n}.py`, text: n === 2 ? many(40) : many(2), title: `fleet: a part (CELL-${n})` }]));
    const round = async (name: string, review: (state: string, tip: (n: number) => string) => void, known = true, p0: (() => ReadonlySet<string>) | null = null, cells: readonly string[] = []) => {
      const w = await world(join(universeRoot, name), prs, undefined, 0), read: number[] = [], path = join(w.d().dir, 'ledger.json'), now = new Date(Date.now() + 7 * 3_600_000);
      const l = JSON.parse(readFileSync(path, 'utf8')) as { goals: Goals };
      for (const n of N) l.goals[`LAND-REPAIR-${n}`]!.at = `2026-12-25T12:5${{ 1: 1, 2: 2, 3: 0, 4: 9, 5: 3 }[n]}:00.000Z`;
      writeFileSync(path, JSON.stringify(l)); mkdirSync(join(w.state, 'review-results'), { recursive: true }); review(w.state, n => w.tip(`fleet/p${n}`));
      const d = () => { const x = w.d(), facts = x.ports.repairFacts!; return { ...x, ...(cells.length ? { policy: { ...x.policy, board: { ...x.policy.board, first: { cells, share: 0.5 } } } } : {}), now, deferLaunch: false, ports: { ...x.ports,
        hosts: () => ['worker-1'], githubLogin: () => false, repairFacts: t => { read.push(t.pr); return facts(t); },
        ...(known ? { repairStanding: repairStandingReader(w.state, x.dir, x.policy, x.policy.ship.cwd) } : {}), ...(p0 ? { releaseP0: p0 } : {}),
        openPrs: () => N.map(n => { const v = x.ports.prView(n)!; return { number: n, state: v.state, isDraft: true, headRefOid: v.head, headRefName: v.branch, baseRefName: v.base, title: v.title, body: '',
          labels: [], isCrossRepository: false, files: [] }; }) as never } satisfies ConductorPorts }; };
      // HQ has the heads of open pull requests from its own fetches.
      for (const n of N) w.d().ports.repairFacts!({ pr: n, branch: `fleet/p${n}`, head: w.tip(`fleet/p${n}`) });
      await runConductorNode('place', d());
      return { read, sent: w.launches.map(x => x.goals[0]!.id), sizes: () => JSON.parse(readFileSync(join(d().dir, 'repair-sizes.json'), 'utf8')) as Record<string, number>, tip: (n: number) => w.tip(`fleet/p${n}`), log: () => readFileSync(join(d().dir, 'events.jsonl'), 'utf8').slice(-6000) };
    };
    const put = (state: string, pr: number, head: string, row: object) => writeFileSync(join(state, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify(row));
    const reviews = (state: string, tip: (n: number) => string) => {
      put(state, 1, tip(1), { verdict: 'warn', findings: [{ class: 'core', text: 'the empty list' }] });
      for (const n of [2, 3, 5]) put(state, n, tip(n), { verdict: 'warn', findings: [{ class: 'edge', text: 'a wish' }] });
      put(state, 4, 'f'.repeat(40), { verdict: 'pass', findings: [] });   // edge: the review of another head says nothing about this one
    };
    const near = await round('near', reviews);
    assert.deepEqual([near.read.slice(0, 2), near.sent[0]], [[3, 5], 'LAND-REPAIR-3'], near.log());
    assert.deepEqual([near.sizes()[near.tip(3)], near.sizes()[near.tip(2)]], [2, 40]);
    // Three clear repairs waited over six hours: the round says so once, the longest first. A clear review at another head is not one.
    const said = near.log().split('\n').filter(l => l.includes('"clear-repair-waits"')).map(l => JSON.parse(l) as { count: number; longest: { pr: number }[] });
    assert.deepEqual([said.length, said[0]?.count, said[0]?.longest.map(x => x.pr).sort()], [1, 3, [2, 3, 5]], near.log());
    // An open P0 cell of the release stands before every smaller and clearer one, also when its review is not clear.
    const first = await round('first', reviews, true, () => new Set(['CELL-1']));
    assert.deepEqual([first.read.slice(0, 2), first.sent[0]], [[1, 3], 'LAND-REPAIR-1'], first.log());
    // A person's order names a repair: it stands first although its review is not clear, also before a P0 cell of the release.
    const named = await round('named', reviews, true, () => new Set(['CELL-2']), ['LAND-REPAIR-1']);
    assert.deepEqual([named.read.slice(0, 2), named.sent[0]], [[1, 2], 'LAND-REPAIR-1'], named.log());
    // edge: a named heavy repair stands before one a light body can take, and a name that is no waiting repair changes nothing.
    const two = ['LAND-REPAIR-1', 'LAND-REPAIR-2'].map(id => ({ id }) as GoalRow), light = (id: string) => id === 'LAND-REPAIR-2';
    assert.deepEqual([lightFirst(two, light), lightFirst(two, light, g => Number(g.id === 'LAND-REPAIR-1'))].map(x => x[0]!.id), ['LAND-REPAIR-2', 'LAND-REPAIR-1']);
    const gone = await round('gone', reviews, true, null, ['LAND-REPAIR-99']);
    assert.equal(gone.sent[0], 'LAND-REPAIR-3', gone.log());
    // edge: the cells of the release cannot be read: the other rules go on.
    const blind = await round('blind', reviews, true, () => { throw new Error('no board'); });
    assert.equal(blind.sent[0], 'LAND-REPAIR-3', blind.log());
    // edge: a review that failed, one that could not be read and one that never read are no clear reviews. Then the size decides, and after it the wait.
    const none = await round('none', (state, tip) => {
      put(state, 2, tip(2), { verdict: 'fail', findings: [] }); put(state, 1, tip(1), { reviewed: false, verdict: 'pass' });
      writeFileSync(join(state, 'review-results', `pr-5-${tip(5).slice(0, 12)}.json`), '{');
    });
    assert.deepEqual([none.read.slice(0, 2), none.sent[0]], [[3, 1], 'LAND-REPAIR-3'], none.log());
    // edge: a world that cannot tell keeps the old order, the newest red first.
    const old = await round('old', reviews, false);
    assert.deepEqual([old.read.slice(0, 2), old.sent[0]], [[4, 5], 'LAND-REPAIR-4'], old.log());

    // A repair cannot starve new goals: at a feature share of 0.3 the first ten places hold at least three of them,
    // and once as many repairs are asked for as may run together, every further place is theirs.
    const policy = (await world(join(universeRoot, 'share'), { 1: { branch: 'fleet/p1' } }, undefined, 0)).d().policy, now = Date.parse('2026-12-26T02:38:00.000Z');
    const row = (id: string, kind: string): GoalRow => ({ id, kind, status: 'verified', at: new Date(now - 3_600_000).toISOString() }) as GoalRow;
    const share = (repairs: number, fresh: number, places = 10): string => {
      const queue = [...Array.from({ length: repairs }, (_, i) => row(`LAND-REPAIR-${i + 1}`, 'land-repair')), ...Array.from({ length: fresh }, (_, i) => row(`NEW-${i + 1}`, 'implement'))];
      const l = { goals: Object.fromEntries(queue.map(g => [g.id, g])), batches: {}, pregates: {} } as unknown as Ledger;
      return repairStage(l, policy, now, join(universeRoot, 'share-state')).spread(queue, 1 - 0.3, () => false).slice(0, places).map(g => (g.kind === 'implement' ? 'n' : 'r')).join('');
    };
    const mixed = share(300, 60, 100), fresh = (s: string) => s.split('n').length - 1;
    assert.deepEqual([fresh(mixed.slice(0, 10)) >= 3, fresh(mixed.slice(0, 10)) <= 4, fresh(mixed)], [true, true, 60], mixed);
    // edge: with no repair every place is a new goal's, and with one repair it does not wait behind them all.
    assert.equal(share(0, 20), 'n'.repeat(10));
    assert.equal(share(1, 20).indexOf('r') >= 0 && share(1, 20).indexOf('r') < 3, true, share(1, 20));
    return { ok: true };
  },
}];
