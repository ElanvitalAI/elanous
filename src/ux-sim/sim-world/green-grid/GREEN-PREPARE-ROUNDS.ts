// The way of a cell to its measuring, round after round, with the shipped graph, rule and book. The facts of the board are given; the bodies are made up.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProofState } from '../../../kit/cell-proof/index.js';
import { needOf, type NeedFacts } from '../../../kit/grid/green-needs.js';
import { prepareBookPath, readPrepareBook, runGreenPrepare, sharePlaces, type Need, type PrepareCell, type PreparePolicy, type PrepareSaid } from '../../../kit/grid/green-prepare.js';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

const MIN = 60_000, waits = (why: string, next?: 'prove' | 'read' | 'repair'): ProofState => ({ state: 'waits', why, ...(next ? { next } : {}) }), refused = (why: string): ProofState => ({ state: 'refused', why });
const facts = (id: string, more: Partial<NeedFacts> = {}): NeedFacts => ({ id, prs: [7], landed: [7], unbound: [], own: true, scenes: ['a/B'], missing: [], state: { state: 'none' }, product: true, live: false, ...more });
const FU = 'FU-MAIN-2D9AD4284FE9';
/** What a cell looks like → its one next step. */
const RULE: readonly (readonly [Need, NeedFacts])[] = [
  ['close', facts(FU, { landed: [], test: 'green' })], ['measure', facts(FU, { test: 'green' })], ['implement', facts(FU, { test: 'red' })], ['trace', facts(FU, { test: 'unknown' })], ['close', facts(FU, { test: 'none' })], ['close', facts(FU)], ['close', facts('SCENE-AUTHOR-AF5F8E')], ['implement', facts('A', { prs: [], landed: [] })], ['implement', facts('A', { landed: [] })], ['trace', facts('A', { prs: [], landed: [], unbound: [9] })],
  ['sign-wait', facts('A', { state: { state: 'accepted', at: '', note: '', scenes: [], mark: '' }, own: false })], ['repair', facts('A', { state: refused('its scene is red on main: C1') })], ['rescene', facts('A', { state: refused('a reader sees a critical gap: x') })],
  ['fix-scene', facts('A', { state: waits('its scene stays green without the product change', 'repair') })], ['rewrite', facts('A', { own: false })], ['write-scene', facts('A', { missing: ['a/B'] })], ['write-scene', facts('A', { scenes: [] })], ['live-rows', facts('A', { missing: ['a/B'], live: true })],
  // A scene is there: what it shows decides, not a word in the row.
  ['measure', facts('A', { live: true })], ['measure', facts('A', { product: false })], ['trace', facts('A', { product: false, sensitive: true })], ['trace', facts('A', { state: waits('the proven landing 1 is not on main') })], ['trace', facts('A', { aside: '3 tries: the build breaks without the change' })],
  // Proven once and only moved: first in line, whatever its landing changed.
  ['measure', facts('A', { state: waits('the scene changed after the scene proof: measure it again', 'prove'), product: false })], ['measure', facts('A', { state: waits('the scene proof is not read yet', 'read'), product: false })], ['measure', facts('A')],
  ['measure', facts('A', { state: waits('the scene proof could not be measured: x', 'prove') })],
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-PREPARE-ROUNDS', title: 'Every yellow cell has one next step, and what falls comes back with its cause', async run(ctx) {
  const office = (name: string) => {
    const root = mkdtempSync(join(ctx.universeRoot, `${name}-`)), w = { now: Date.parse('2026-12-25T09:00:00Z'), cells: new Map<string, { need: Need; why: string; organ: string }>(), sent: [] as string[][], said: new Map<string, PrepareSaid>(), elsewhere: [] as string[], fails: false };
    const put = (id: string, need: Need, why = need as string, organ = 'src/kit'): void => { w.cells.set(id, { need, why, organ }); };
    const list = (): PrepareCell[] => [...w.cells].map(([cell, c]) => ({ cell, promise: cell, ...c, mark: `${c.need} ${c.why}` }));
    const round = async (policy: Partial<PreparePolicy> = {}) => { const line = await runGreenPrepare(root, { now: () => w.now, cells: list, elsewhere: () => w.elsewhere, does: ['trace', 'rewrite'], others: ['implement', 'measure', 'sign-wait'],
      start: (id, _need, cells) => { if (w.fails) throw new Error('no place on any computer'); w.sent.push(cells.map(c => c.cell)); if (!w.said.has(id)) w.said.set(id, 'runs'); }, said: id => w.said.get(id)! }, { places: 2, cells: 3, turns: 3, bundleMs: 60 * MIN, resultMs: 600 * MIN, ...policy }); w.now += 5 * MIN; return line; };
    /** the last bundle answers */ const answer = (said: PrepareSaid, back = 1): void => { w.said.set(`green-prepare-${readPrepareBook(root).count - back + 1}`, said); };
    return { root, w, put, round, answer, book: () => readPrepareBook(root) };
  };
  try {
    for (const [need, f] of RULE) assert.deepEqual([need, needOf(f)[0]], [need, need], JSON.stringify(f));

    // The share of the places: few cells wait → most prepare, many → most measure, each side keeps one, nobody holds a place it cannot use.
    const lines = { low: 100, high: 400 }; assert.deepEqual([[20, 8, 8], [200, 8, 8], [900, 8, 8], [20, 1, 8], [900, 1, 8], [20, 8, 0], [20, 0, 8], [20, 1, 1]].map(([stock, measure, prepare]) => Object.values(sharePlaces(stock!, lines, { measure: measure!, prepare: prepare! }))),
      [[2, 6], [4, 4], [6, 2], [1, 7], [1, 7], [8, 0], [0, 8], [1, 1]]);

    // Small bundles of one organ. A verdict gives the cell a body; the change on the board makes it ready, and it counts once.
    const a = office('way'); for (const id of ['t1', 't2', 't3', 't4']) a.put(id, 'trace'); a.put('far', 'trace', 'trace', 'src/far'); a.put('m', 'measure'); a.put('i', 'implement'); a.put('s', 'fix-scene');
    const first = await a.round(); assert.deepEqual([a.w.sent, first.stock, a.book().idle], [[['t1', 't2', 't3'], ['far']], 1, { 'fix-scene': 1 }], 'a step nobody does is counted');
    a.answer({ answers: [{ cell: 't1', verdict: 'again', body: 'green-verify' }, { cell: 't2', why: 'the landing cannot be told' }, { cell: 't3', verdict: 'again' }] }, 2); await a.round();
    assert.deepEqual([a.book().cells.t1!.card?.verdict, a.book().cells.t2!.turns, a.book().cells.t3!.turns, a.book().cards], ['again', 1, 1, { again: 1 }], 'a verdict without a body is none'); assert.deepEqual(a.w.sent[2]?.[0], 't4', 'a cell that was not looked at goes before one that was');
    a.put('t1', 'measure'); const got = await a.round(); assert.deepEqual([got.ready, got.stock], [1, 2]); assert.equal((await a.round()).ready, 1);

    // It falls in the measuring: it comes back with the cause. The third time a person gets it, and it stands in no bundle until something about it changes.
    const b = office('back'); b.put('c', 'measure'); await b.round();
    for (const n of [1, 2, 3]) { b.put('c', 'trace', `the build breaks ${n}`); await b.round(); if (n < 3) { assert.equal(b.book().cells.c!.turns, n); b.answer({ answers: [{ cell: 'c', verdict: 'again', body: 'green-verify' }] }); await b.round(); b.put('c', 'measure'); await b.round(); } }
    assert.deepEqual([b.book().people.c?.why, b.w.sent.length, b.book().idle], ['trace: it came back: the build breaks 3', 2, {}]); await b.round(); assert.equal(b.w.sent.length, 2); b.put('c', 'trace', 'its landing changed'); await b.round(); assert.deepEqual([b.book().people, b.w.sent.length], [{}, 3]);

    // A body that is silent, one that did not start, a verdict nobody acted on, and a change that did not help are turns, each with its cause.
    const c = office('mute'); c.put('c', 'rewrite'); await c.round(); c.w.now += 61 * MIN; await c.round(); assert.deepEqual([c.book().cells.c!.why, c.w.sent.length], ['it said nothing for too long', 2]);
    c.answer({ answers: [{ cell: 'c', verdict: 'words', body: 'writer' }] }); await c.round(); c.w.now += 601 * MIN; await c.round(); assert.equal(c.book().cells.c!.why, 'words by writer changed nothing in time');
    const e = office('unhelped'); e.put('c', 'rewrite'); await e.round(); e.answer({ answers: [{ cell: 'c', verdict: 'words', body: 'writer' }] }); await e.round(); e.put('c', 'rewrite', 'still copied'); await e.round(); assert.equal(e.book().cells.c!.why, 'words did not help: still copied');
    const d = office('shut'); d.put('c', 'rewrite'); d.w.fails = true; assert.equal((await d.round()).running, 0); assert.equal(d.book().cells.c!.why, 'the body did not start: no place on any computer');

    // 12-31: a start that no server or reader took is no turn. The cell never goes to a person for it; it is tried again an hour later, and other causes still count.
    const g = office('lost'); g.put('c', 'rewrite');
    for (const n of [1, 2, 3, 4, 5]) {
      await g.round(); assert.equal(g.w.sent.length, n); g.answer({ answers: [], cut: n % 2 ? 'reader is not available' : 'Antigravity did not start within 60 seconds. If this keeps happening, restart it.' });
      await g.round(); assert.deepEqual([g.book().cells.c!.turns, g.book().people, g.w.sent.length], [0, {}, n], 'it waits its hour'); g.w.now += 61 * MIN;
    }
    for (const n of [1, 2, 3]) { await g.round(); g.answer({ answers: [{ cell: 'c', why: 'the landing cannot be told' }] }); await g.round(); assert.equal(g.book().cells.c!.turns, n % 3); }
    assert.equal(g.book().people.c?.why, 'rewrite: the landing cannot be told');

    // The stop switch opens nothing and still counts; another program's cell is left alone; an install in the middle of a round loses nothing.
    const f = office('stop'); f.put('c', 'rewrite'); f.put('m', 'measure'); const off = await f.round({ places: 0, shut: 'width stops new chunks' }); assert.deepEqual([off.why, off.stock, f.w.sent], ['width stops new chunks', 1, []]);
    f.w.elsewhere = ['c']; await f.round(); assert.deepEqual(f.w.sent, []); f.w.elsewhere = []; await f.round(); await f.round(); assert.deepEqual(f.w.sent, [['c']], 'the bundle that runs is remembered');
    mkdirSync(join(f.root, 'loop-agents/grid'), { recursive: true }); writeFileSync(prepareBookPath(f.root), '{'); await assert.rejects(f.round(), 'a broken book starts nothing'); assert.equal(f.w.sent.length, 1);
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'the way of a cell to its measuring is broken', diff: saw(error) }; }
} }];
