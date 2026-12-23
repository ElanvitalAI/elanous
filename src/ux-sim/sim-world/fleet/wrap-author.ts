// WRAP-AUTHOR (12-23) — what must be true at the end is written down before a body starts and read line by line after it.
// Real: the rules of the contract and of the person's harness, the step itself, the graph with its policy and ARG. Synthetic: the brain's
// words, the clock, and the scene that says whether the goal is open.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadWrapPolicy, runBodyWrap, type WrapRow } from '../../../worker/body-wrap.js';
import { cutOf } from '../../../kit/fleet-conductor/cut-body.js';
import { amend, authorGoal, authorWords, guarded, linesOf, readConditions, type AuthorInput } from '../../../worker/wrap-author.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';

const proof = { kind: 'sim', ref: 'fleet/PART', status: 'exists' };
const contract = (claim: string, edge = 'The list file cannot be read', security4 = 'none') => `\n## CONTRACT\n\`\`\`yaml\n${JSON.stringify({ contract: 'goal-contract@1', core: [{ id: 'C1', claim, security4, proof }],
  edges: [{ id: 'E1', case: edge, expect: 'pinned', proof }], sim: { device: 'fleet', status: 'exists' }, universe: [{ id: 'U1', universe: 'test', event: 'The list is read through the command', proof }] })}\n\`\`\`\n`;
const GOOD = 'The command lists every row of the file, in the order of the file';
const WROTE = ['The command prints the three rows of a file with three rows', 'With an unreadable file the command says so and exits 1'];
async function author(goal: string, o: Partial<AuthorInput> & { says?: (n: number) => string | null; each?: number } = {}) {
  const p = loadWrapPolicy(); let clock = 0;
  const asked: string[] = [];
  const r = await authorGoal({ goal, exists: () => true, wallMs: p.authorMs, bigFiles: p.authorBigFiles, now: () => clock, green: async () => false,
    ask: async prompt => { asked.push(prompt); clock += o.each ?? 20_000; return (o.says ?? (() => `Here they are:\n${JSON.stringify(WROTE)}`))(asked.length); }, ...o });
  return { ...r, asked, texts: r.lines.map(l => l.text) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WRAP-AUTHOR',
  title: 'The conditions of a goal are looked at, written once when they are missing or weak, checked line by line, and changed once when another company agrees',
  async run(ctx) {
    try {
      // A goal with its own conditions costs no call. One without them, or with ones nobody can check, gets them once.
      const own = await author(`Make the list.${contract(GOOD)}`), none = await author('Make the list.');
      const weak = await author('Make the list.\nDone when:\n- it works\n- a person approves the page by hand, manually check every row\n- the command prints the rows in the order of the file');
      assert.deepEqual([own.state, own.calls, own.texts.length, none.state, none.calls, none.texts], ['kept', 0, 3, 'written', 1, WROTE]);
      assert.deepEqual([weak.state, weak.calls, weak.texts], ['written', 1, ['the command prints the rows in the order of the file', ...WROTE]]);
      assert.ok(weak.asked[0]!.includes('«it works»') && weak.asked[0]!.includes('required human work'), weak.asked[0]);
      // A drafted goal has one line of its own. The writer is shown it and asked for the rest only; «nothing more» keeps it, silence does not count as that.
      const drafted = `Make the list.${contract(GOOD, `The change is taken out again: ${GOOD}`)}`;
      const more = await author(drafted), enough = await author(drafted, { says: () => '[]' }), mute = await author(drafted, { says: () => null });
      assert.ok(more.asked[0]!.includes(`These lines stand already`) && more.asked[0]!.includes(`\n- ${GOOD}\n`), more.asked[0]);
      assert.deepEqual([more.texts, enough.state, enough.texts, mute.state], [[GOOD, ...WROTE], 'kept', [GOOD], 'weak']);
      // Done already, a path that is not there, a proof that cannot be run: the body is told, and no goal is stopped.
      const already = await author(`Make the list.${contract(GOOD)}`, { green: async () => true }), unread = await author(`Make the list.${contract(GOOD)}`, { green: async () => { throw new Error('no runner'); } });
      const gone = await author(`Make the list.\n## Files\n- src/list/old-name.ts\n${contract(GOOD)}`, { exists: () => false });
      assert.ok(authorWords(already).includes('fleet/PART is green before any change') && unread.notes[0]!.includes('is not known') && gone.notes[0]!.includes('src/list/old-name.ts'), JSON.stringify([already.notes, unread.notes, gone.notes]));
      assert.deepEqual([own.notes, already.state, unread.state, gone.state], [[], 'kept', 'kept', 'kept']);
      // Time and brain: past the three minutes no second question is asked, and a silent or senseless brain leaves the goal's own words.
      const many = `Make the lists.\n## Files\n${Array.from({ length: 7 }, (_, i) => `- src/list/part-${i}.ts`).join('\n')}\n`;
      const big = await author(many, { says: n => JSON.stringify(n === 1 ? WROTE.slice(0, 1) : WROTE) }), slow = await author(many, { each: 200_000 });
      const silent = await author('Make the list.', { says: () => null }), senseless = await author('Make the list.', { says: () => '["it works"]' });
      const down = await author('Make the list.', { ask: async () => { throw new Error('429'); } });
      assert.deepEqual([big.calls, big.texts, slow.calls, slow.texts], [2, WROTE, 1, WROTE]);
      assert.deepEqual([silent, senseless, down].map(r => [r.state, r.calls, r.lines.length, r.notes.at(-1)!.includes('conditions of this goal are weak')]), Array(3).fill(['weak', 1, 0, true]));
      // After the work: a line without its assertion goes back alone; the same assertion does not stand for two lines.
      const dir = join(ctx.universeRoot, 'artifacts'), test = "expect(rows).toEqual(['a', 'b', 'c']);\nexpect(code).toBe(1);\nif (left !== 0) {\n  throw new Error('rows are left');\n}\n"; mkdirSync(dir, { recursive: true });
      const hand = (conditions?: unknown) => { writeFileSync(join(dir, 'self-check.json'), JSON.stringify({ run: 'fleet/PART', conditions })); return readConditions(dir, none.lines, f => f === 'src/list.test.ts' ? test : null); };
      const a = { file: 'src/list.test.ts', assert: "expect(rows).toEqual(['a', 'b', 'c'])" }, b = { file: 'src/list.test.ts', assert: 'expect(code).toBe(1)' };
      const half = hand({ W1: a }).no, twice = hand({ W1: a, W2: a }).no, made = hand({ W1: a, W2: { ...b, assert: 'expect(code).toBe(2)' } }).no;
      assert.ok(half?.includes('1 of 2') && half.includes('W2: With an unreadable') && !half.includes('W1: The command prints the three rows of a file with three rows ('), half ?? '');
      assert.ok(twice?.includes('stands for W1') && made?.includes('is not in src/list.test.ts') && hand().no?.includes('2 of 2'), `${twice} ${made}`);
      assert.equal(hand({ W1: a, W2: b }).no, null);
      // An assertion on three lines, named on one, is that assertion; one other word makes it another.
      const oneLine = { ...b, assert: "if (left !== 0) { throw new Error('rows are left'); }" };
      assert.equal(hand({ W1: a, W2: oneLine }).no, null);
      assert.ok(hand({ W1: a, W2: { ...oneLine, assert: oneLine.assert.replace('left !== 0', 'left !== 1') } }).no?.includes('is not in src/list.test.ts'));
      // A line the code contradicts: changed only with the word of another company, and never for secrets, money, deletion or customers.
      const wrong = hand({ W1: a, W2: { wrong: 'src/list.ts:4 creates the file', instead: 'With an unreadable folder the command says so and exits 1' } }).wrong!;
      const says = (word: string | null) => async () => word;
      assert.equal(await amend('Make the list.', wrong, says('AGREE the code makes it'), 1000), null);
      // Every goal of the fleet carries the same rules, and they name secrets and deletion: the goal itself still does not.
      const ruled = `Make the list.\n${/Rules \(read AGENTS[\s\S]*?(?=\n\n)/u.exec(readFileSync(join(policiesDir(), 'fleet-conductor.yaml'), 'utf8').replaceAll('\n    ', '\n'))![0]}`;
      assert.ok(/secrets/u.test(ruled) && !guarded(ruled) && guarded(ruled.replace('the list', 'the customer list')), ruled.slice(0, 300));
      const kept = await Promise.all([amend('Make the list.', wrong, says('KEEP it is possible'), 1000), amend('Make the list.', wrong, says(null), 1000), amend('Make the list.', wrong, null, 1000),
        amend('Delete the old rows of the customer list.', wrong, says('AGREE'), 1000), amend(`Make the list.${contract(GOOD, undefined, 'secret')}`, wrong, says('AGREE'), 1000), amend('Make the list.', { ...wrong, instead: 'it works' }, says('AGREE'), 1000)]);
      assert.ok(kept.every(k => k !== null), JSON.stringify(kept));
      // The graph: the same open line goes back twice and then up; a wrong condition goes back to the author once and through the work again.
      const walk = async (words: (n: number) => string | null) => { const rows: WrapRow[] = []; let n = 0;
        const r = await runBodyWrap({ acts: ['continue', 'author'], record: x => rows.push(x), step: async name => name === 'check' ? words(++n) : null, repair: async () => null });
        return { ok: r.ok, limit: r.limit, cut: cutOf(`incomplete blocked · the self-check did not pass · body-wrap: ${r.why}`), path: rows.map(x => x.step) }; };
      const open = await walk(() => 'conditions: 1 of 2 lines have no proof'), back = await walk(n => n === 1 ? 'condition-wrong: W2 «x» · y' : null), again = await walk(() => 'condition-wrong: W2 «x» · y');
      assert.deepEqual([open.ok, open.limit, open.path.filter(s => s === 'check').length], [false, 'same', 3]);
      // A repair that ended at once without doing anything is not written down as done.
      const dead: WrapRow[] = []; let asked = 0;
      await runBodyWrap({ acts: ['continue', 'author'], record: x => dead.push(x), step: async name => name === 'check' && ++asked === 1 ? 'conditions: 1 of 2 lines have no proof' : null, repair: async () => 'exit 1' });
      assert.deepEqual(dead.filter(x => x.step === 'repair').map(x => [x.outcome, x.why]), [['failed', 'exit 1']]);
      // Twice asked for the same line is work left: the next body has another brain. A condition that nobody may change is for a person.
      assert.deepEqual([open.cut, again.cut], ['gave up', null]);
      assert.deepEqual([back.ok, back.path.filter(s => s === 'author').length, back.path.filter(s => s === 'work').length], [true, 2, 2], back.path.join());
      assert.deepEqual([again.ok, again.limit, again.path.filter(s => s === 'author').length], [false, 'same', 2], again.path.join());
      assert.equal(linesOf(`Make it.${contract(GOOD)}`).length, 3);
      ctx.recorder.event('wrap-author', { calls: { own: own.calls, none: none.calls, big: big.calls, slow: slow.calls }, seconds: { own: own.ms / 1000, none: none.ms / 1000, big: big.ms / 1000 }, kept });
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'the conditions of a goal differ', diff: e instanceof Error ? e.message.slice(0, 1500) : String(e) }; }
  },
}];
