// 12-31: a start command too long for Linux was refused 399 times. Cells lost their three turns to it and stood on the list for a person, and no command took them off.
// The shipped command, book and round; the board, the refused starts and the bodies are made up.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { againPath, readAgain } from '../../../kit/grid/green-again.js';
import { prepareBookPath, readPrepareBook, runGreenPrepare, type PrepareCell } from '../../../kit/grid/green-prepare.js';
import { directorAgain } from '../../../kit/requirement-judge/edge-ruling.js';
import type { SimWorldScenario } from '../types.js';
import { type } from './green-cli-hand.js';
import { saw } from './saw.js';

const FAULT = 'rescene: words: it was refused three times (s1, s2, s3), the last: mission startup shell failed · check the base commit and ask again';
const promise = (claim: string, security4 = 'none'): GoalContract => ({ core: [{ id: 'C1', claim, security4, proof: { kind: 'sim', ref: 'a/B' } }], edges: [] }) as unknown as GoalContract;
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-AGAIN-AFTER-A-REFUSED-START', title: 'A cell that only a refused start kept goes on; every other cell stays, and it can be taken back', async run(ctx) {
  try {
    const root = mkdtempSync(join(ctx.universeRoot, 'again-')), at = Date.parse('2026-12-31T03:00:00Z'); mkdirSync(join(root, 'loop-agents/grid'), { recursive: true });
    const names = ['good', 'moved', 'read', 'money', 'unknown', 'named', 'unproven', 'noreader'], cells = names.map((cell): PrepareCell => ({ cell, promise: cell, organ: 'src/kit', need: 'rescene', why: 'a reader sees a gap', mark: `m-${cell}` }));
    writeFileSync(prepareBookPath(root), JSON.stringify({ count: 0, bundles: [], proposals: {}, ready: [], stock: 0, needs: {}, cards: {}, idle: {}, cells: Object.fromEntries(cells.map(c => [c.cell, { need: c.need, why: c.why, mark: c.mark, turns: 0 }])),
      people: Object.fromEntries(cells.map(c => [c.cell, { why: c.cell === 'read' ? 'rescene: a reader says that a person decides' : c.cell === 'noreader' ? 'rescene: reader is not available' : FAULT, at, mark: c.mark }])) }));
    const round = () => runGreenPrepare(root, { now: () => at + 60_000, cells: () => cells, elsewhere: () => [], does: ['rescene'], others: [], start: () => undefined, said: () => 'runs' }, { places: 0, shut: 'shut', cells: 3, turns: 3, bundleMs: 1, resultMs: 1 });
    const deps = { now: () => at, promises: () => names.map(id => ({ id, contract: id === 'money' ? promise('the payment of a customer is booked', 'authz') : id === 'unknown' ? promise('x', 'unknown') : promise('a line is shown') })),
      refusedStarts: (cell: string) => ['unproven', 'noreader'].includes(cell) ? [] : ['fc-1', 'fc-2', 'fc-3'], refusedByName: (cell: string) => cell === 'named' };
    const eln = (...words: string[]) => type(root, ['again', ...words], deps), people = () => Object.keys(readPrepareBook(root).people).sort();

    // It asks for a cause, takes at most twenty, and writes nothing before --go.
    assert.equal((await eln('good')).code, 2); assert.equal((await eln(...Array.from({ length: 21 }, (_, i) => `c${i}`), '--why', 'x')).code, 2);
    const look = JSON.parse((await eln(...names, 'nobody', '--why', 'the start command was too long', '--json')).said) as { wrote: boolean; go: { cell: string; batches: string[] }[]; stay: Record<string, string> };
    assert.deepEqual([look.wrote, look.go.map(c => c.cell), look.go[0]!.batches, readAgain(root)], [false, ['good', 'moved', 'noreader'], ['fc-1', 'fc-2', 'fc-3'], []]);
    assert.deepEqual(['read', 'money', 'unknown', 'named', 'unproven', 'nobody'].map(c => [/cause stands/, /DIRECTOR decides/, /DIRECTOR decides/, /by name/, /no refused start/, /does not wait/].findIndex(r => r.test(look.stay[c]!))), [0, 1, 1, 3, 4, 5]);

    // The next round carries it out: off the list with its turns, no verdict and no reading added. A cell that changed meanwhile stays as it is.
    const did = JSON.parse((await eln('good', 'moved', '--why', 'the start command was too long', '--go', '--by', 'OP', '--json')).said) as { id: string }, row = readAgain(root)[0]!;
    assert.deepEqual([row.by, row.why, row.at, row.kind === 'again' && row.cells[0]!.was], ['OP', 'the start command was too long', at, { why: FAULT, at, mark: 'm-good', turns: 0 }]); assert.ok(people().includes('good'), 'the command itself does not touch the book of the round');
    const book = readPrepareBook(root); book.people.moved = { ...book.people.moved!, at: at + 1, why: 'another cause' }; writeFileSync(prepareBookPath(root), JSON.stringify(book)); appendFileSync(againPath(root), '{"torn\n');
    await round(); assert.deepEqual([people(), readPrepareBook(root).again?.[did.id]?.cells], [['money', 'moved', 'named', 'noreader', 'read', 'unknown', 'unproven'], { good: 'again', moved: 'left: something about it changed meanwhile' }]);
    assert.deepEqual([readPrepareBook(root).cells.good!.turns, readPrepareBook(root).cells.good!.card, readPrepareBook(root).ready], [0, undefined, []]);
    await round(); assert.ok(!people().includes('good'), 'one ask works once');

    // A sensitive cell goes only with DIRECTOR's own row for exactly this name, written after the failure, and one row counts once.
    const decisions = join(root, 'DECISIONS.tsv'), when = (min: number) => new Date(at + min * 60_000).toISOString(); let now = at + 10 * 60_000;
    const say = (min: number, name: string, by = 'DIRECTOR') => appendFileSync(decisions, `${when(min)}\t${name}\tread\t${by}\t${by}\n`), door = { ...deps, now: () => now, allowed: (cell: string) => directorAgain(cell, decisions) };
    const ask = async (...words: string[]) => JSON.parse((await type(root, ['again', ...words, '--why', 'no server took it', '--json'], door)).said.split('\n').find(l => l.startsWith('{'))!) as { id?: string; go: { cell: string; row?: string }[]; stay: Record<string, string> };
    say(-1, 'GREEN-AGAIN-money-OK'); say(1, 'GREEN-AGAIN-money-OK', 'OP'); say(1, 'GREEN-AGAIN-mon-OK'); say(60, 'GREEN-AGAIN-unknown-OK'); say(1, 'GREEN-AGAIN-named-OK'); say(1, 'GREEN-AGAIN-read-OK');
    const shut = await ask('money', 'unknown', 'named', 'read'); assert.deepEqual([shut.go, ['money', 'unknown', 'named', 'read'].map(c => [/not written after/, /not written after/, /by name/, /cause stands/].findIndex(r => r.test(shut.stay[c]!)))], [[], [0, 0, 2, 3]], 'an old row, one of the future, of another seat or for another name opens nothing, nor does a row against a refusal by name');
    say(2, 'GREEN-AGAIN-money-OK'); assert.deepEqual((await ask('money')).go.map(c => [c.cell, c.row]), [['money', when(2)]]); assert.equal((await ask('money')).go.length, 1, 'a look uses nothing');
    const once = await ask('money', '--go'); await round(); assert.ok(!people().includes('money')); assert.deepEqual([readPrepareBook(root).ready, readPrepareBook(root).cells.money!.card], [[], undefined], 'no green comes from it');
    const fails = () => { const b = readPrepareBook(root); b.people.money = { why: FAULT, at: now, mark: 'm-money' }; writeFileSync(prepareBookPath(root), JSON.stringify(b)); }; fails(); assert.match((await ask('money')).stay.money!, /not written after this failure/, 'a second failure needs a new row');
    now += 10 * 60_000; say(15, 'GREEN-AGAIN-money-OK'); assert.equal((await ask('money', '--go')).go.length, 1); assert.match((await ask('money')).stay.money!, /is used/, 'one row, one ask'); await round(); assert.ok(once.id);

    // Back: the old row returns word for word; what nobody asked cannot be taken back.
    assert.equal((await eln('--undo', 'again-none')).code, 2); assert.equal((await eln('--undo', did.id)).code, 0); await round();
    assert.deepEqual([readPrepareBook(root).people.good, readPrepareBook(root).people.moved!.why], [{ why: FAULT, at, mark: 'm-good' }, 'another cause']);
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'a cell kept by a refused start does not go on as promised', diff: saw(error) }; }
} }];
