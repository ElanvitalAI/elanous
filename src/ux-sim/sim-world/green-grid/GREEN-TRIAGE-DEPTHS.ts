// One yellow cell goes down the depths of the shipped graph until a look settles it. The brains are made up; the graph, the rules, the card file and the
// repository the lines are looked up in are real.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readPrepareBook, runGreenPrepare, type PrepareAnswer } from '../../../kit/grid/green-prepare.js';
import { readCards, runGreenTriage, saveCard, triageNumbers, triageStops, voidWhy, type Card, type Look, type TriageCell } from '../../../kit/grid/green-triage.js';
import { landedCode, parseLook, runTriageDoor, type NamedCell } from '../../../kit/grid/green-triage-live.js';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

const MIN = 60_000, policy = { dodge: 0.3, dodge_looks: 10, second_every: 20, differ: 0.15, differ_reads: 7 }, bodies = { again: 'green-verify', method: 'hands', words: 'hands', scene: 'hands', rebuild: 'roster', split: 'hands', merge: 'hands', close: 'hands', person: 'DIRECTOR' };
const cellOf = (cell = 'A', more: Partial<TriageCell> = {}): TriageCell => ({ cell, mark: 'm', why: 'its scene stays green without the product change', back: 0, sensitive: false, rows: { C1: { step: false }, C2: { step: true }, E1: { step: false }, U1: { step: false } }, ...more });
const good = (verdict: string, at = 'goal:C1'): Look => ({ verdict, at: [at], why: `line one says it and the ${verdict} follows`, next: `do ${verdict}` }), dodge: Look = { verdict: 'person', at: ['goal:C1'], why: 'a person has to look', next: 'ask' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-TRIAGE-DEPTHS', title: 'The cheapest look that can tell decides, and an answer that dodges does not count', async run(ctx) {
  const at = { now: Date.parse('2026-12-25T09:00:00Z') }, fresh = (name: string): string => mkdtempSync(join(ctx.universeRoot, `${name}-`)), p = { now: () => at.now, line: (f: string, n: number) => f === 'src/a.ts' && n <= 40, onBoard: (id: string) => ['A', 'B'].includes(id), bodies };
  /** brains answer in turn; what each was asked is kept */
  const office = (root: string, said: Record<string, Look | null>, machine: Look | null = null, whole = true, free = ['agy', 'claude', 'grok', 'other']) => {
    const asked: string[] = [];
    return { asked, go: (cell = cellOf()) => runGreenTriage(root, cell, { ...p, machine: () => machine, look: async (depth, not, doubt, last = []) => { const brain = free.find(b => !not.includes(b) && !last.includes(b)) ?? free.find(b => !not.includes(b)); if (!brain) return null; asked.push(`${doubt ? 'doubt ' : ''}${depth} ${brain}`); at.now += MIN; const look = said[doubt ? 'doubt' : depth]; return look ? { look, brain, whole, sessionId: `session-${asked.length}`, model: 'sim' } : null; } }, policy) };
  };
  try {
    // A look that can tell ends it; no deeper one is asked.
    const d0 = office(fresh('d0'), {}, good('method')), first = await d0.go(); assert.deepEqual([first.card?.depth, first.card?.brain, d0.asked], ['D0', 'machine', []]);
    const deeper: Look = { deeper: 'look at the code' }, one = office(fresh('d1'), { D1: good('words') }), two = await one.go(); assert.deepEqual([two.card?.depth, two.card?.body, one.asked], ['D1', 'hands', ['D1 agy']]);
    // Down to the proof, and the proof is read by another company than the code. Several promises alone split no cell before the code was read.
    const all = office(fresh('d4'), { D1: good('split'), D2: deeper, D3: deeper, D4: good('scene', 'src/a.ts:12') }), last = await all.go(); assert.deepEqual([last.card?.depth, last.card?.at, all.asked], ['D4', ['src/a.ts:12'], ['D1 agy', 'D2 agy', 'D3 agy', 'D4 claude']]);

    // New work is doubted by another company first: it stands when nobody can show it wrong, and the better verdict stands when somebody can.
    const code1 = 'src/a.ts:12'; for (const [doubt, want] of [[good('rebuild', code1), 'rebuild'], [good('scene', code1), 'scene'], [dodge, 'rebuild']] as const) { const o = office(fresh('doubt'), { D1: deeper, D2: deeper, D3: good('rebuild', code1), doubt }), end = await o.go(); assert.deepEqual([end.card?.verdict, o.asked.slice(2)], [want, ['D3 agy', 'doubt D3 claude']]); }

    // One company alone has room (12-25, the whole evening): a new conversation of it reads the proof, doubts new work, and reads on after a dodge.
    const alone = async (said: Record<string, Look | null>) => { const o = office(fresh('alone'), said, null, true, ['agy']), end = await o.go(); return [end.card?.verdict, ...o.asked]; };
    assert.deepEqual([await alone({ D1: deeper, D2: deeper, D3: deeper, D4: good('scene', 'src/a.ts:12') }), await alone({ D1: deeper, D2: deeper, D3: good('rebuild', 'src/a.ts:12'), doubt: dodge }), await alone({ D1: dodge, D2: good('words') })],
      [['scene', 'D1 agy', 'D2 agy', 'D3 agy', 'D4 agy'], ['rebuild', 'D1 agy', 'D2 agy', 'D3 agy', 'doubt D3 agy'], ['words', 'D1 agy', 'D2 agy']]);

    // What does not count: each rule once, and the honest neighbour of it.
    const v = (l: Look, depth: 'D1' | 'D3' | 'D4' = 'D3', whole = true, earlier: Card[] = []): string | null => voidWhy(l, cellOf(), depth, whole, earlier, p), code = 'src/a.ts:12';
    for (const [bad, ok] of [
      [v(dodge, 'D1'), v({ ...dodge, tried: 'ran it on two servers', stuck: 'both have no camera' }, 'D1')], [v({ ...good('scene', code), why: '이 칸은 못 잰다' }), v({ ...good('scene', code), why: '이 칸은 못 잰다', tried: 'x', stuck: 'y' })], [v(good('scene', 'src/a.ts:99')), v(good('scene', code))], [v(good('scene', 'goal:C1')), v(good('words'), 'D1')],
      [v({ ...good('scene', code), why: 'Its scene stays green, without the product change.' }), v({ ...good('scene', code), why: 'it only reads the constant of the test' })], [v(good('rebuild', code), 'D3', false), v(good('rebuild', code))], [v({ ...good('method', code), drops: ['C1'] }), v({ ...good('method', code), drops: ['C2', 'E1'] })],
      [v({ ...good('merge'), into: 'A' }), v({ ...good('merge'), into: 'B' })], [v(good('close'), 'D1'), v({ ...good('close'), at: ['#56001'] }, 'D1')], [v({ why: 'x', next: 'y', at: [code] }), v(good('again', code))], [v({ ...good('again', code), next: ' ' }), null], [v(good('scene', code), 'D3', true, [{ verdict: 'scene', why: good('scene').why, cell: 'A' } as Card]), v(good('scene', code), 'D3', true, [{ verdict: 'method', why: good('scene').why, cell: 'A' } as Card])],
    ] as const) { assert.ok(bad, 'a dodge was taken'); assert.equal(ok, null); }
    const whole = last.card!; assert.equal(saveCard(fresh('card'), whole), null); for (const k of ['cell', 'depth', 'verdict', 'why', 'next', 'body', 'brain', 'mark'] as const) assert.ok(saveCard(fresh('card'), { ...whole, [k]: '' }), k); assert.ok(saveCard(fresh('card'), { ...whole, at: [] }));

    // One dodge: another company reads one depth down. Two: DIRECTOR has it, with what was wrong. Every look stands in the file.
    const root = fresh('dodge'), x = office(root, { D1: dodge, D2: good('words') }), once = await x.go(); assert.deepEqual([once.card?.verdict, x.asked], ['words', ['D1 agy', 'D2 claude']]);
    const y = office(root, { D1: dodge, D2: dodge }), twice = await y.go(cellOf('B')); assert.deepEqual([twice.card?.verdict, twice.card?.body, y.asked], ['person', 'DIRECTOR', ['D1 agy', 'D2 claude']]); const n = triageNumbers(readCards(root)); assert.deepEqual([n.brains, n.verdicts, n.minutes.D1], [{ agy: { looks: 2, dodged: 2 }, claude: { looks: 2, dodged: 1 } }, { words: 1, person: 1 }, 1]);
    // A brain that dodges too often is not asked again, and a day later it is. A sensitive cell is closed by DIRECTOR only.
    const lazy = fresh('lazy'); for (let i = 0; i < 6; i++) await office(lazy, { D1: dodge, D2: good('words') }).go(cellOf(`L${i}`)); for (let i = 0; i < 4; i++) await office(lazy, { D1: dodge, D2: good('words') }).go(cellOf(`M${i}`)); const z = office(lazy, { D1: { ...good('close'), at: ['#56001'] } }), shut = await z.go(cellOf('A', { sensitive: true })); assert.deepEqual([z.asked, shut.card?.body, shut.card?.sensitive], [['D1 claude'], 'DIRECTOR', true]);
    at.now += 25 * 60 * MIN; const back = office(lazy, { D1: good('words') }); await back.go(cellOf('N')); assert.deepEqual(back.asked, ['D1 agy']);
    // Nobody is free: no card and no guess.
    const none = office(fresh('none'), { D1: null }), empty = await none.go(); assert.deepEqual([empty.card, empty.why], [undefined, 'no brain has room for a look']);

    // One card of twenty is judged by another company; too many other verdicts stop new bundles.
    const seen = fresh('second'), rounds: string[] = []; for (let i = 0; i < 40; i++) { const o = office(seen, { D1: { ...good('words'), why: `ground ${i}` } }); await o.go(cellOf(`S${i}`)); rounds.push(...o.asked); } assert.deepEqual([rounds.length, rounds.filter(r => r === 'D1 claude').length, triageNumbers(readCards(seen)).second], [42, 2, { read: 2, differ: 0 }]);
    const nums = { verdicts: {}, minutes: {}, brains: {} }; assert.deepEqual([triageStops({ ...nums, second: { read: 7, differ: 1 } }, policy), !!triageStops({ ...nums, second: { read: 7, differ: 2 } }, policy), triageStops({ ...nums, second: { read: 2, differ: 2 } }, policy)], [null, true, null]);

    // The bundle at HQ: a real repository, a real landing, and answers as a brain writes them.
    const repo = join(ctx.universeRoot, 'triage-repo'), git = (...a: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim(), put = (f: string, t: string): void => { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), t); };
    mkdirSync(repo); git('init', '-q'); put('src/kit/door.ts', 'export const a = 1;\n'); git('add', '.'); git('commit', '-qm', 'first'); put('src/kit/door.ts', 'export const a = 1;\nexport const openTheDoor = (): boolean => true;\n'); git('commit', '-qam', 'the door opens (#701)');
    const row = (claim: string, u = `somebody opens ${claim}`) => ({ contract: 'goal-contract@1', sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim, security4: 'none', proof: { kind: 'sim', ref: 'gg/D', status: 'new' } }], edges: [{ id: 'E1', case: `the lock of ${claim}`, expect: 'fixed', proof: { kind: 'sim', ref: 'gg/D', status: 'new' } }], universe: [{ id: 'U1', universe: 'test', event: u, proof: { kind: 'sim', ref: 'gg/D', status: 'new' } }] });
    const items: NamedCell[] = [['DOOR', 'the front door opens'], ['T1', 'one'], ['T2', 'two'], ['T3', 'three'], ['BARE', 'nothing said']].map(([id, claim]) => ({ id: id!, title: claim!, status: 'yellow', evidence: 'landed #701', ...(id === 'BARE' ? {} : { contract: row(claim!, id === 'DOOR' ? undefined : 'the shipped path is used') }) })); const texts: string[] = [], replies = ['Here it is: {"deeper":"the code"}', '```json\n{"deeper":"the code"}\n```', '{"verdict":"scene","at":["src/kit/door.ts:2"],"quotes":["export const openTheDoor = (): boolean => true;"],"why":"line two opens it and nothing looks at it","next":"write a scene that calls it"}'];
    const ask = { root: fresh('hq'), repo, stampRoot: fresh('stamps'), main: git('rev-parse', 'HEAD'), limitMs: 60 * MIN, cells: [{ cell: 'DOOR', need: 'write-scene' as const, why: 'no scene', mark: 'm' }, { cell: 'T1', need: 'rewrite' as const, why: 'copied', mark: 'm' }, { cell: 'BARE', need: 'rewrite' as const, why: 'no contract', mark: 'm' }] };
    const got = await runTriageDoor(ask, items, { now: () => at.now, sleep: async ms => { at.now += ms; }, ask: text => async () => { texts.push(text); return { reply: replies.shift()!, brain: 'agy', sessionId: `session-${++at.now}`, model: 'sim' }; } });
    assert.deepEqual(got.map(a => [a.cell, a.verdict, a.body]), [['DOOR', 'scene', 'green-hands'], ['T1', 'words', 'green-hands'], ['BARE', 'words', 'green-hands']], JSON.stringify(got)); assert.ok(texts[2]!.includes('2: export const openTheDoor') && texts[2]!.includes('all of it') && !texts[0]!.includes('openTheDoor'), 'only the third look reads the code'); assert.equal(texts.length, 3, 'the copied event line needs no brain');
    // A large file is shown around the landed lines only, and then nobody may say that the product does not do it.
    put('src/kit/long.ts', `${Array.from({ length: 900 }, (_, i) => `export const line${i} = ${i};`).join('\n')}\n`); git('add', '.'); git('commit', '-qm', 'long'); put('src/kit/long.ts', `${Array.from({ length: 900 }, (_, i) => `export const line${i} = ${i === 500 ? '"the landed one"' : i};`).join('\n')}\n`); git('commit', '-qam', 'one line of it (#702)');
    const part = landedCode(repo, 'HEAD', [702], 5000), full = landedCode(repo, 'HEAD', [702], 50_000); assert.deepEqual([part.whole, part.text.includes('501: '), part.text.includes('\n10: '), full.whole, full.text.includes('\n10: ')], [false, true, false, true, true]);
    const busy = await runTriageDoor(ask, items, { now: () => at.now, sleep: async ms => { at.now += ms; }, ask: () => null }); assert.deepEqual(busy[0], { cell: 'DOOR', later: true }); assert.deepEqual([parseLook('no'), parseLook('{"verdict":"again"}{"verdict":"again"}')], [{}, { verdict: 'again' }]);
    replies.push('{"deeper":"x"}', '{"deeper":"x"}', '{"verdict":"scene","at":["src/kit/door.ts:2"],"quotes":["export const closeTheDoor = 1;"],"why":"w","next":"n"}', '{"deeper":"x"}');
    const made = await runTriageDoor({ ...ask, root: fresh('made'), cells: ask.cells.slice(0, 1) }, items, { now: () => at.now, sleep: async () => {}, ask: () => async () => ({ reply: replies.shift()!, brain: 'agy', sessionId: `session-${++at.now}`, model: 'sim' }) }); assert.deepEqual([made[0]!.verdict, made[0]!.body], ['person', 'DIRECTOR'], 'a line that is not there counts for nothing');

    replies.push('{"deeper":"x"}', '{"deeper":"x"}', '{"deeper":"x"}', '{"verdict":"scene","at":["src/kit/door.ts:2"],"quotes":["export const openTheDoor = (): boolean => true;"],"why":"line two opens it and nothing looks","next":"look at it"}'); let slept = 0;
    const alone1 = await runTriageDoor({ ...ask, root: fresh('one-company'), cells: ask.cells.slice(0, 1) }, items, { now: () => at.now, sleep: async ms => { slept += ms; at.now += ms; }, ask: (_, not) => not.includes('agy') ? null : async () => ({ reply: replies.shift()!, brain: 'agy', sessionId: `session-${++at.now}`, model: 'sim' }) }); assert.deepEqual([alone1[0]!.verdict, slept], ['scene', 0], 'nobody waits for a company that is not there');

    // In the round: a cell nobody looked at loses no turn, and a verdict «person» puts it on the list at once.
    const book = fresh('book'), answers: PrepareAnswer[][] = [[{ cell: 'P', later: true }], [{ cell: 'P', verdict: 'person', body: 'DIRECTOR', why: 'the CEO decides it' }]], round = async (): Promise<void> => { await runGreenPrepare(book, { now: () => at.now, cells: () => [{ cell: 'P', promise: 'p', organ: 'o', need: 'trace', why: 'w', mark: 'm' }], elsewhere: () => [], does: ['trace'], others: [], start: () => {}, said: () => ({ answers: answers.shift()! }) }, { places: 1, cells: 1, turns: 3, bundleMs: MIN, resultMs: MIN }); };
    await round(); await round(); assert.deepEqual([readPrepareBook(book).cells.P!.turns, readPrepareBook(book).bundles.length], [0, 1]); await round(); assert.equal(readPrepareBook(book).people.P!.why, 'the CEO decides it');
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'a cell is not sorted as the plan says', diff: saw(error) }; }
} }];
