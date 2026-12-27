// Scenes of collecting and of the steps. The repository, the measuring, the seal and the store are real; servers, the clock and what a scene is worth are made up.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { collectChunk, liveDoors, type CollectPorts, type DoorPolicy, type EndedChunk } from '../../../kit/grid/green-collect.js';
import { mayStart, nextStep, type StartFacts, type StepHistory } from '../../../kit/grid/green-steps.js';
import { advanceStep } from '../../../kit/grid/green-step-book.js';
import type { ChunkOutcome } from '../../../kit/grid/green-command-types.js';
import { measureProposals, type MeasurementResult, type Proposal } from '../../../kit/undo-records/measure.js';
import { readUndoStore } from '../../../kit/undo-records/store.js';
import { saw } from './saw.js';

export type Truth = 'red' | 'green' | 'broken';
const MIN = 60_000, policy = { sample: 5, share: 0.9, stepMax: 5 }, doors: DoorPolicy = { doors: 2, attempts: 3, doorMs: 60 * MIN, cells: 10 };
const outcome = (batch: string, o: Partial<ChunkOutcome> = {}): ChunkOutcome => ({ batch, endedAt: 2, cells: ['a'], finished: ['a'], proposed: ['a'], stamped: ['a'], false: [], unmeasured: [], money: 0, ...o });
const history = (outcomes: ChunkOutcome[] = [], o: Partial<StepHistory> = {}): StepHistory => ({ step: 3, changedAt: 1, outcomes, lowered: [], lost: [], ...o });
const facts = (): StartFacts => ({ stepMax: 5, valuesError: null, ledgerError: null, hourSpent: 0, daySpent: 0, runningCost: 0, nextCost: 1, hourLimit: 25, dayLimit: 300, hqLoad: 20, maxLoad: 70, brainRoom: true, branch: 'find-lines', falseAtFloor: false, cause: null });
const put = (at: string, text: string): void => { mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); };

/** A small HQ whose servers answer after `takes` minutes of a clock the scene moves. */
export function hq(home: string, truth: Readonly<Record<string, Truth>>, takes = 10) {
  const repo = join(home, 'repo'), stampRoot = join(home, 'state'), git = (...a: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], { encoding: 'utf8' }).trim();
  mkdirSync(repo, { recursive: true }); git('init', '-q'); git('commit', '--allow-empty', '-qm', 'start');
  const ident = (cell: string): string => cell.replace(/\W/gu, '_');
  for (const c of Object.keys(truth)) { put(join(repo, `src/product/${c}.ts`), `export const ${ident(c)} = {\n  fixed: true,\n};\n`); put(join(repo, `src/ux-sim/sim-world/gg/${c}.ts`), `export const scene = '${c}';\n`); put(join(repo, `src/ux-sim/worlds/packs/gg/${c}.yaml`), `schema: 1\nworld: gg\nscenarios:\n  - id: ${c}\n    module: src/ux-sim/sim-world/gg/${c}.ts\n`); }
  git('add', '-A'); git('commit', '-qm', 'The cells land (#1001)'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
  const rowsOf = (cells: readonly string[]): Proposal[] => cells.map(c => ({ cell: c, row: 'C1', text: `${c} is fixed`, scene: `gg/${c}`, parts: [{ text: 'it is fixed', patch: `diff --git a/src/product/${c}.ts b/src/product/${c}.ts\n--- a/src/product/${c}.ts\n+++ b/src/product/${c}.ts\n@@ -1,3 +1,3 @@\n export const ${ident(c)} = {\n-  fixed: true,\n+  fixed: false,\n };\n` }] }));
  const w = { now: 0, opened: [] as { id: string; host: string; cells: string[] }[], silent: new Set<string>(), hosts: ['captain', 'checker', 's1', 's2', 's3', 's4'], answers: new Map<string, { at: number; host: string; results: MeasurementResult[] }>() };
  const measure = (rows: readonly Proposal[]): MeasurementResult[] => measureProposals({ repo, stateRoot: stampRoot, rows, commit: main, noStore: true }, { run: (checkout, scene) => {
    const c = scene.split('/')[1]!, cut = execFileSync('cat', [join(checkout, `src/product/${c}.ts`)], { encoding: 'utf8' }).includes('fixed: false'), red = truth[c] === 'broken' || cut && truth[c] === 'red';
    return { status: red ? 'red' : 'green', firstRedLine: red ? 'it is not fixed' : '', runId: cut ? 'without' : 'with', numbers: {} };
  } });
  const live = liveDoors({ dir: join(home, 'doors'), repo, stampRoot, evidenceOf: () => 'landed #1001', hosts: () => [] });
  const ports: CollectPorts = { dir: live.dir, store: live.store, now: () => w.now, hosts: () => w.hosts,
    start: (id, host, rows) => { w.opened.push({ id, host, cells: rows.map(r => r.cell) }); w.answers.set(id, { at: w.now + takes * MIN, host, results: measure(rows) }); },
    answer: id => { const a = w.answers.get(id); return !a ? 'gone' : w.silent.has(a.host) || w.now < a.at ? 'runs' : a.results; } };
  const chunk = (batch: string, cells: readonly string[], o: Partial<EndedChunk> = {}): EndedChunk => ({ batch, endedAt: 2, past: ['captain', 'checker'], money: 0, proposals: rowsOf(cells), cells, givenUp: [], ...o });
  /** Looks every five minutes, as the command does. */
  const collect = (c: EndedChunk, each: () => void = () => {}): ChunkOutcome => { for (let i = 0; i < 100; i++) { const got = collectChunk(c, ports, doors); if (got) return got; w.now += 5 * MIN; each(); } throw new Error('the chunk was never judged'); };
  return { w, ports, chunk, collect, repo, main, stampRoot, stamps: () => readUndoStore(stampRoot).records.map(r => `${r.cell} ${r.without} ${r.server}`).sort() };
}
const scenario = (id: string, title: string, run: (home: string) => void): SimWorldScenario => ({ id, title, async run() {
  const home = mkdtempSync(join(tmpdir(), 'green-command-'));
  try { run(home); return { ok: true }; } catch (error) { return { ok: false, reason: id, diff: saw(error) }; } finally { rmSync(home, { recursive: true, force: true }); }
} });

export const scenarios: readonly SimWorldScenario[] = [
  scenario('GREEN-COMMAND-G4', 'A cell called proven that another server cannot prove: the whole chunk stays yellow, and the canary goes down one step, once', home => {
    const q = hq(home, { a: 'red', b: 'green', c: 'red' }), got = q.collect(q.chunk('bad', ['a', 'b', 'c']));
    assert.deepEqual([got.stamped, got.false, got.unmeasured], [[], ['b'], []]); assert.match(got.why!.b!, /stayed green/u); assert.deepEqual(q.stamps(), [], 'no stamp of this chunk is in the store');
    assert.ok(q.w.opened.every(d => !['captain', 'checker'].includes(d.host)), 'the door is a server that said nothing yet');
    const h = history([got]), first = advanceStep(home, h, 3, policy); assert.deepEqual([first.move, first.step], ['down', 2]); assert.match(first.why, /bad called b proven/u);
    assert.equal(advanceStep(home, history([got, got]), 4, policy).step, 2, 'the same false cell reported twice is one step');
    const low = join(home, 'low'), lowered = advanceStep(low, history([got], { step: 5 }), 3, { ...policy, stepMax: 2 }); assert.deepEqual([lowered.step, advanceStep(low, history([got], { step: 5 }), 4, policy).step], [1, 1], 'the book holds the step that was said');
    assert.ok(mayStart({ ...facts(), falseAtFloor: true })); assert.equal(mayStart({ ...facts(), falseAtFloor: true, cause: 'the frame is repaired' }), null);
  }),
  scenario('GREEN-COMMAND-G5', 'A false cell in one chunk leaves another chunk alone', home => {
    const q = hq(home, { a: 'red', b: 'green', c: 'red' }), good = q.chunk('good', ['a', 'c']); assert.equal(collectChunk(good, q.ports, doors), null, 'its door still measures');
    assert.deepEqual(q.collect(q.chunk('bad', ['b'])).false, ['b']); assert.deepEqual(q.collect(good).stamped, ['a', 'c']); assert.equal(q.stamps().length, 2);
  }),
  scenario('GREEN-COMMAND-G6', 'Half of the servers go away at once: one step down, and what is finished stays', home => {
    const h = history([outcome('done')], { lost: [{ id: 'spots', at: 2, gone: 2, total: 4 }] }), got = advanceStep(home, h, 3, policy); assert.deepEqual([got.move, got.step], ['down', 2]);
    assert.equal(advanceStep(home, h, 4, policy).step, 2, 'one loss is one step'); assert.equal(nextStep({ ...h, lost: [{ id: 'one', at: 2, gone: 1, total: 4 }] }, 3, policy).move, 'unmeasured');
    const q = hq(home, { a: 'red', c: 'red' }), c = q.chunk('half', ['a', 'c']); collectChunk(c, q.ports, { ...doors, cells: 1 }); q.w.silent.add('s1'); q.w.hosts = ['captain', 's2', 's3'];
    assert.deepEqual(q.collect(c).stamped, ['a', 'c']); assert.equal(q.w.opened.filter(d => d.cells.includes('c')).length, 1, 'the half that was measured is not measured again');
  }),
  scenario('GREEN-COMMAND-G8-G14', 'The stop switch and the bounds of money start nothing new, and what runs comes to its end', home => {
    const q = hq(home, { a: 'red' }), c = q.chunk('runs', ['a']); collectChunk(c, q.ports, doors);
    assert.match(mayStart({ ...facts(), stepMax: 0 })!, /stop/u); assert.match(mayStart({ ...facts(), hourSpent: 20, runningCost: 4.5 })!, /hour/u); assert.match(mayStart({ ...facts(), daySpent: 299, runningCost: 0.5 })!, /day/u); assert.equal(mayStart({ ...facts(), hourSpent: 20, runningCost: 4 }), null, 'up to the bound, not past it');
    assert.deepEqual(q.collect(c).stamped, ['a']);
  }),
  scenario('GREEN-COMMAND-G10-VALUES', 'A value or the ledger that cannot be read starts nothing, and one line names it', () => {
    assert.match(mayStart({ ...facts(), valuesError: 'hour_usd' })!, /hour_usd/u); assert.match(mayStart({ ...facts(), ledgerError: 'the ledger is locked' })!, /locked/u); assert.match(mayStart({ ...facts(), daySpent: null })!, /daySpent/u);
    assert.ok(mayStart({ ...facts(), brainRoom: false })); assert.equal(mayStart({ ...facts(), brainRoom: false, branch: 'receipt' }), null, 'work without a brain goes on');
  }),
  scenario('GREEN-COMMAND-DOOR-SILENT', 'A door that never answers, or HQ that dies while it collects: another server is asked, nothing is stored twice, and it comes to an end', home => {
    const q = hq(home, { a: 'red', b: 'red', x: 'broken' }), c = q.chunk('quiet', ['a', 'b', 'x']); q.w.silent.add('s1');
    const got = q.collect(c); assert.deepEqual([got.stamped, got.false, got.unmeasured], [['a', 'b'], [], ['x']]); assert.match(got.why!.x!, /baseline not green/u);
    const of = (cell: string): string[] => q.w.opened.filter(d => d.cells.includes(cell)).map(d => d.host); assert.deepEqual(of('a'), ['s1', 's2']); assert.equal(of('x').length, doors.attempts, 'bounded');
    assert.deepEqual(q.collect(c), got); assert.equal(q.stamps().length, 2, 'one stamp for each cell');
    // HQ dies between the writing of the first stamp and the second.
    let died = false; const p: CollectPorts = { ...q.ports, dir: join(home, 'again'), store: (h, r, m) => { if (r[0]!.cell === 'b' && !died) { died = true; throw new Error('HQ died'); } q.ports.store(h, r, m); } }, d = q.chunk('dies', ['a', 'b']); q.w.silent.clear();
    collectChunk(d, p, doors); q.w.now += 20 * MIN; assert.throws(() => collectChunk(d, p, doors), /HQ died/u); assert.deepEqual(collectChunk(d, p, doors)?.stamped, ['a', 'b']); assert.equal(q.stamps().length, 4, 'the first one was not written again');
    // The rows of two cells come mixed, and the chunk needs more waves of doors than its attempts: each answer goes to its own cell, and the last wave is still asked.
    const m = hq(join(home, 'mixed'), { a: 'red', b: 'green' }), mixed = m.chunk('mixed', ['a', 'b']), [x, y] = mixed.proposals as [(typeof mixed.proposals)[number], (typeof mixed.proposals)[number]];
    const second = { ...x, row: 'E1' }, end = m.collect({ ...mixed, proposals: [x, y, second] }); assert.deepEqual([end.false, end.proposed], [['b'], ['a', 'b']]); assert.match(end.why!.b!, /C1/u); assert.equal(end.why!.a, undefined);
    const names = Array.from({ length: 9 }, (_, i) => `w${i}`), many = hq(join(home, 'waves'), Object.fromEntries(names.map(n => [n, 'red' as const])), 55); let waves: ChunkOutcome | null = null; for (let i = 0; !waves && i < 200; i++) { waves = collectChunk(many.chunk('waves', names), many.ports, { ...doors, cells: 1 }); many.w.now += 5 * MIN; }
    assert.deepEqual([waves!.stamped.length, waves!.unmeasured], [9, []]);
    // No server is left at all.
    q.w.hosts = ['captain', 'checker']; const none = q.collect(q.chunk('nobody', ['a'])); assert.deepEqual([none.stamped, none.false, none.unmeasured], [[], [], ['a']]);
  }),
  scenario('GREEN-COMMAND-G11', 'The canary goes up only when enough cells came to an end', () => {
    const names = Array.from({ length: 100 }, (_, i) => `c${i}`), row = (n: number, lent = 100, batch = 'one') => outcome(batch, { cells: names.slice(0, lent), finished: names.slice(0, n) }), of = (o: ChunkOutcome[], step = 1) => { const r = nextStep(history(o, { step }), 3, { ...policy, sample: 100 }); return [r.move, r.step]; };
    assert.deepEqual(of([row(89)]), ['stay', 1]); assert.deepEqual(of([row(90)]), ['up', 2]); assert.deepEqual(of([row(99, 99)]), ['unmeasured', 1], 'one cell short'); assert.deepEqual(of([row(50, 50), row(50, 50)]), ['unmeasured', 1], 'the same chunk said twice');
    assert.deepEqual(of([row(50, 50), row(40, 50, 'two')]), ['up', 2]); assert.deepEqual(of([row(100)], 5), ['stay', 5]); assert.equal(nextStep(history([row(100)], { step: 4 }), 3, { ...policy, stepMax: 2 }).step, 2, 'step_max holds');
  }),
];
