// CEO-TICK-READS-THE-STAGES: on 12-23 at 09:31 and 09:46 the CEO tick named only «HQ load, cause not observed» and held the same order
// again, while the stage table showed 0 judge signatures an hour. The real tick runs on a state root; the fakes are the eln door and the host.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { starters } from '../../../kit/op-mandate/index.js';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import { loadOrderRoutes } from '../../../msg/order-routes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CEO-TICK-READS-THE-STAGES',
  title: 'The CEO tick names the red stages, and a deviation that its order did not clear becomes one search for the cause',
  async run({ universeRoot: root, recorder }) {
    const routes = loadOrderRoutes().symptoms;
    const expectedRoutes: Record<string, string> = {
      supply: 'STAGE-RED-CAUSE-SUPPLY', hands: 'STAGE-RED-CAUSE-HANDS', impl: 'STAGE-RED-CAUSE-IMPL',
      pregate: 'STAGE-RED-CAUSE-PREGATE', review: 'STAGE-RED-CAUSE-REVIEW', judge: 'STAGE-RED-CAUSE-JUDGE',
      'cheap-check': 'STAGE-RED-CAUSE-CHEAP-CHECK', train: 'STAGE-RED-CAUSE-TRAIN',
      land: 'STAGE-RED-CAUSE-LAND', 'rail-install': 'STAGE-RED-CAUSE-RAIL-INSTALL',
    };
    for (const [stage, cell] of Object.entries(expectedRoutes)) {
      const route = routes[`cause-search:${stage}`];
      if (route?.cell !== cell || route.find !== true || route.act !== undefined) {
        return { ok: false, reason: `stage cause route changed: ${stage}`, diff: JSON.stringify(route) };
      }
    }
    const t0 = Date.parse('2026-12-23T00:31:00Z'), at = (tick: number) => t0 + tick * 15 * 60_000;
    const file = (path: string, value: unknown) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), JSON.stringify(value)); };
    const stage = (id: string, value: number, red: boolean) => ({ id, owner: `${id}-owner`, why: `${id} ${value}`, red, value });
    const posts: string[][] = [];
    const tick = async (n: number, table: boolean, minutesOld = 1, load = 3.6, o: { cut?: string; dir?: string; stages?: unknown[]; top?: string[] } = {}) => {
      const dir = o.dir ? join(root, o.dir) : root;
      if (table) file(join(o.dir ?? '.', 'stage-capacity/latest.json'), { at: new Date(at(n) - minutesOld * 60_000).toISOString(), stages: o.stages ?? [stage('judge', 0, true), stage('impl', 130, true), stage('land', 98, false)] });
      posts.length = 0;
      const row = await runCeoTick({ root: dir, nowMs: at(n), version: '0.4.25', door: argv => { posts.push([...argv]); return o.cut && argv.includes(o.cut) ? { rc: 124, out: '' } : { rc: 0, out: `#${n}` }; },
        ports: { fedKpi: () => null, loadPerCpu: () => load, hqCauses: () => [], hqTop: () => o.top ?? ['git grep 1.6', '41 under bun elanous.mjs land train serve 2.1'] } });
      const mine = [row.heal, ...(row.also ?? [])].filter(h => h && /^(hq-overload|stage-red)/u.test(h.key));
      return { missing: row.observe.missing.includes('kpi_tree'), unread: (row as { unobserved?: string[] }).unobserved?.filter(u => u.startsWith('kpis.')).length, red: row.deviations.filter(d => d.symptom === 'stage-red').map(d => d.key),
        acts: Object.fromEntries(mine.map(h => [h!.key, h!.held ?? (h!.search ? 'search' : 'order')])),
        cells: posts.filter(p => p[0] === 'release' && p[2] === 'add').map(p => p[3]).sort(), letters: posts.filter(p => p[0] === 'msg' && p.join(' ').includes('impl 130')).map(p => p[p.indexOf('--to') + 1]), titles: posts.filter(p => p[0] === 'release' && p[2] === 'add').map(p => p[4]).join('\n'), body: posts.map(p => p[p.indexOf('--body') + 1]).join('\n') };
    };
    const [first, second, third] = [await tick(0, true, 1, 3.6, { top: ['first reading 1.6'] }), await tick(1, true), await tick(2, true)];
    // the overload is gone for one tick and comes back within the day: the search that is open has it, no second order
    await tick(3, true, 1, 0.5);
    const back = await tick(4, true);
    const stale = await tick(5, true, 90);
    // a search whose cell command was cut short goes out next tick as that cell, not as a letter to the owner
    await tick(0, true, 1, 0.5, { dir: 'cut' });
    const cut = await tick(1, true, 1, 0.5, { dir: 'cut', cut: 'STAGE-RED-CAUSE-IMPL' }), resent = await tick(2, true, 1, 0.5, { dir: 'cut' }), after = await tick(3, true, 1, 0.5, { dir: 'cut' });
    // a table with no stage in it says nothing about the work, so the unread KPI tree still counts
    const empty = await tick(0, true, 1, 0.5, { dir: 'empty', stages: [] });
    // red elsewhere but neither KPI read: the tree is missing · one of the two read: it is not, and the row names the unread one
    const other = [stage('impl', 130, true)], neither = await tick(0, true, 1, 0.5, { dir: 'neither', stages: other }), one = await tick(0, true, 1, 0.5, { dir: 'one', stages: [...other, stage('land', 98, false)] });
    const ps = [{ pid: 9, ppid: 1, pcpu: 1, cmd: '/usr/bin/bun /x/elanous.mjs land train serve' }, ...[20, 21].map(pid => ({ pid, ppid: 9, pcpu: 50, cmd: 'git show' })), { pid: 30, ppid: 1, pcpu: 90, cmd: 'alone' },
      { pid: 40, ppid: 1, pcpu: 0, cmd: 'busy parent' }, { pid: 41, ppid: 40, pcpu: 900, cmd: 'one big child' }];
    const seen = {
      first: [first.missing, first.red, first.acts, first.cells], back: [back.acts['hq-overload:unobserved'], back.cells], second: [second.acts, second.cells, second.body.includes('41 under bun elanous.mjs land train serve'), second.body.includes('first reading'), second.titles.includes('find the cause')],
      cut: [cut.cells, resent.cells, resent.letters, after.cells, after.letters], empty: empty.missing, neither: [neither.missing, neither.unread], one: [one.missing, one.unread],
      third: [third.acts, third.cells], stale: [stale.missing, stale.red], starters: starters(ps, 3),
    };
    recorder.event('ceo-tick.stages', seen);
    const want = {
      first: [false, ['stage-red:judge', 'stage-red:impl'], { 'hq-overload:unobserved': 'first-sight', 'stage-red:judge': 'first-sight', 'stage-red:impl': 'first-sight' }, []], back: ['cause-search-open', []],
      second: [{ 'hq-overload:unobserved': 'search', 'stage-red:judge': 'search', 'stage-red:impl': 'search' }, ['HQ-OVERLOAD-CAUSE-UNKNOWN', 'STAGE-RED-CAUSE-IMPL', 'STAGE-RED-CAUSE-JUDGE'], true, false, true],
      cut: [['STAGE-RED-CAUSE-IMPL', 'STAGE-RED-CAUSE-JUDGE'], ['STAGE-RED-CAUSE-IMPL'], [], [], []], empty: true, neither: [true, 2], one: [false, 1],
      third: [{ 'hq-overload:unobserved': 'cause-search-open', 'stage-red:judge': 'cause-search-open', 'stage-red:impl': 'cause-search-open' }, []],
      stale: [true, []], starters: ['2 under bun elanous.mjs land train serve 1.0', '1 under busy parent 9.0'],
    };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: JSON.stringify({ seen, want }) };
  },
}];
