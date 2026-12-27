// MEASURE-COUNTS-AS-ROSTER. S: goals that measure board cells come in at the ask door. Q: are they the roster's own work, do they leave room for
// building, and does one cell get one body? A: the shipped board reading, door, placement and harvest run here; servers and bodies are synthetic.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askedState } from '../../../kit/fleet-conductor/ask-terms.js';
import { withConductorLock } from '../../../kit/fleet-conductor/external-goal.js';
import { nodeHarvest, nodePlace, nodeRead, readLedger, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { cellNames, measuresOn } from '../../../kit/fleet-conductor/measures.js';
import { MEMORY_STOP } from '../../../worker/batch-room.js';
import { place } from './ask-share.js';
import { world } from './asked-goal-terms.js';
import { goal } from './fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const BOARD = [{ id: 'OPEN-1', status: 'yellow' }, { id: 'OPEN-2', status: 'red' }, { id: 'MET', status: 'green' }];
const on = (...cells: string[]) => measuresOn(cells, 'sim', BOARD);
const sent = (root: string, measures: ReturnType<typeof on>, asks: number, cells: number, hosts: number, plain?: number): number[] => { const r = place(root, { title: '', terms: { measures }, ...(plain ? { plain } : {}), asks, cells, hosts, want: [0, 0] }); return [r.asks, r.cells]; };
const CASES: Record<string, { title: string; run(root: string): Promise<unknown>; want: unknown }> = {
  'HALF-WHILE-BUILDING-WAITS': { title: 'Goals that measure open cells take half of the places while building waits', run: async root => sent(root, on('OPEN-1'), 10, 10, 10), want: [5, 5] },
  'ALL-WHEN-NOTHING-WAITS': { title: 'With nothing to build they take every place', run: async root => sent(root, on('OPEN-1'), 6, 0, 6), want: [6, 0] },
  'BUILDING-KEEPS-ITS-FLOOR': { title: 'Asks and measuring goals together leave four places of ten to building', run: async root => sent(root, on('OPEN-1'), 20, 10, 10, 10), want: [6, 4] },
  'LOOKED-AT-AGAIN': { title: 'A cell that turned green while the goal waited gets no body, and one of two leaves an ordinary ask', want: { over: ['failed', 'nothing left to measure: already green on board 0.4.27: OPEN-1'], half: ['verified', false], still: ['verified', true] },
    async run(root) {
      const w = await world(root), [a, b, c] = [await w.ask('A', { measures: on('OPEN-1') }), await w.ask('B', { measures: on('OPEN-2', 'MET') }), await w.ask('C', { measures: on('OPEN-3') })], d = w.deps(5);
      const board = [{ id: 'OPEN-1', status: 'green' }, { id: 'OPEN-2', status: 'yellow' }, { id: 'MET', status: 'green' }, { id: 'OPEN-3', status: 'yellow' }].map(x => ({ ...x, title: x.id, priority: 'P0' }));
      await nodeRead({ ...d, ports: { ...d.ports, hosts: () => [], boards: () => ['0.4.27'], boardList: () => board, roster: () => [], throughput: () => ({ lands: null, target: null }) } } as unknown as ConductorDeps);
      const [ga, gb, gc] = [a, b, c].map(run => Object.values(readLedger(d).goals).find(g => g.askRunId === run)!);
      return { over: [ga!.status, ga!.why], half: [gb!.status, gb!.terms?.measures?.roster], still: [gc!.status, gc!.terms?.measures?.roster] };
    } },
  'BOARD-DECIDES': { title: 'A goal for a green or unknown cell is an ask, whatever its asker says', want: { said: [[true, 'open on board sim'], [false, 'already green on board sim: MET'], [false, 'not on board sim: GONE']], places: [3, 7], bad: [null, null, ['A', 'B']] },
    run: async root => ({ said: [on('OPEN-1', 'OPEN-2'), on('OPEN-1', 'MET'), on('GONE', 'MET')].map(m => [m.roster, m.why]), places: sent(root, on('MET'), 10, 10, 10), bad: [cellNames(' , '), cellNames('A;rm'), cellNames('A, B,A')] }) },
  'ONE-BODY-PER-CELL': { title: 'A cell somebody measures is refused with the name of its holder, and is free when that one ends',
    want: { first: 'run-one', twice: 'measured already: OPEN-1 by run-one', other: 'run-three', chunk: 'measured already: GRID-1 by grid chunk c1', over: 'run-five', six: 'run-six', waits: ['verified', 'waits in the line for the conductor’s next round'], same: 'measured already: OPEN-9 by run-six', ends: [['run-six', 'verified'], ['run-nine', 'failed', 'measured already: OPEN-7 by run-ten']], free: 'run-seven' },
    async run(root) {
      const w = await world(root), ledger = join(w.dir, 'ledger.json'), put = (fn: (l: { goals: Record<string, { askRunId?: string; status: string }>; chunks?: unknown }) => void): void => { const l = JSON.parse(readFileSync(ledger, 'utf8')); fn(l); writeFileSync(ledger, JSON.stringify(l)); };
      const chunk = (end?: object) => put(l => { l.chunks = { c1: { batch: 'c1', goals: { 'GRID-1': 'piece-1' }, ...(end ? { end } : {}) } }; });
      const first = await w.ask('ONE', { measures: on('OPEN-1') }), twice = await w.ask('TWO', { measures: on('OPEN-2', 'OPEN-1') }), other = await w.ask('THREE', { measures: on('OPEN-2') });
      chunk(); const taken = await w.ask('FOUR', { measures: on('GRID-1') }); chunk({ why: 'over' }); const over = await w.ask('FIVE', { measures: on('GRID-1') });
      // While the conductor writes, an ask waits in the line and its number answers. The same cell is refused at once, and once more by the round that takes the line in.
      const hold = async (names: readonly [string, string][]): Promise<string[]> => { const held: Promise<string>[] = []; withConductorLock(w.dir, 'other', new Date(), 30, () => { for (const [n, c] of names) held.push(w.ask(n, { measures: on(c) })); }); return Promise.all(held); };
      const [six] = await hold([['SIX', 'OPEN-9']]), state = askedState(w.dir, 'run-six', '~'), waits = [state?.status, state?.why], [same] = await hold([['EIGHT', 'OPEN-9']]);
      await hold([['NINE', 'OPEN-7']]); await w.ask('TEN', { measures: on('OPEN-7') });
      nodeHarvest(w.deps(2)); const ends = ['run-six', 'run-nine'].map(run => { const g = w.goal(run); return g.status === 'failed' ? [run, g.status, g.why] : [run, g.status]; });
      put(l => { for (const g of Object.values(l.goals)) if (g.askRunId === 'run-one') g.status = 'failed'; });
      return { first, twice, other, chunk: taken, over, six, waits, same, ends, free: await w.ask('SEVEN', { measures: on('OPEN-1') }) };
    } },
  'BOARD-GOAL-WAITS': { title: "The board's own goal for a cell waits while a goal sent by hand works on it, another cell goes on, and it starts when that one ended",
    want: { first: ['OPEN-2', 'ask'], held: ['same-failure', 'a goal sent by hand works on this cell already'], later: ['OPEN-1'] },
    async run(root) {
      const w = await world(root), ledger = join(w.dir, 'ledger.json'), put = (fn: (l: { goals: Record<string, unknown> }) => void): void => { const l = JSON.parse(readFileSync(ledger, 'utf8')); fn(l); writeFileSync(ledger, JSON.stringify(l)); };
      const run = await w.ask('BY-HAND', { commitOnly: true, measures: on('OPEN-1') }); put(l => { for (const c of ['OPEN-1', 'OPEN-2']) l.goals[c] = goal(c, 'verified'); });
      const names = (from = 0): string[] => w.launched.slice(from).map(x => String(x.goal.id)).map(id => id === w.goal(run).id ? 'ask' : id).sort();
      for (const min of [1, 2, 3]) nodePlace(w.deps(min)); const first = names(), wait = readLedger(w.deps(3)).goals['OPEN-1']!.wait;
      put(l => { for (const g of Object.values(l.goals) as { askRunId?: string; status: string }[]) if (g.askRunId === run) g.status = 'done'; const b = (l as unknown as { batches: Record<string, unknown> }).batches; for (const k of Object.keys(b)) delete b[k]; });
      const n = w.launched.length; nodePlace(w.deps(4)); return { first, held: [wait?.code, wait?.why], later: names(n) };
    } },
  'ANSWER-COMES-BACK': { title: 'The last words of the body are at HQ under the number of the goal', want: [null, 'stopped|true|line one\nline two', 'stopped|true|line one\nline two'],
    async run(root) {
      const out: unknown[] = [];
      for (const [i, said] of ['child harness stopped: infra_interrupted', `${MEMORY_STOP}: this body held 900 MB`].entries()) {   // the second leaves the harvest early
        const w = await world(join(root, `${i}`)); w.words.said = said; const run = await w.ask('TABLE', { commitOnly: true, measures: on('OPEN-1') }); nodePlace(w.deps(1));
        if (!i) out.push(askedState(w.dir, run, '~')!.answer); w.ended.add(w.goal(run).host!); nodeHarvest(w.deps(3));
        const a = askedState(w.dir, run, '~')!.answer as { state: string; summary: string; reply: string } | null; out.push([a?.state, !!a?.summary.includes('branch elanous/dev/'), a?.reply].join('|'));
      }
      return out;
    } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, c]): SimWorldScenario => ({ id: `MEASURE-COUNTS-${name}`, title: c.title,
  async run(ctx) { const r = await c.run(ctx.universeRoot); ctx.recorder.event('measure', { r }); return JSON.stringify(r) === JSON.stringify(c.want) ? { ok: true as const } : { ok: false as const, reason: 'measuring goals did not stand where they belong', diff: JSON.stringify({ r, want: c.want }) }; } }));
