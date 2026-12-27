import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { doorResolveWith, loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import type { ReadAsk } from '../../../land-graph/smart-merge/second-read.js';
import { exerciseSameLineCombine } from '../ops/smart-merge-revert-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** One conflict block goes back to the same brain with the lines that are wrong; the blocks that were right are not written again. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-SECOND-READ', title: 'An answer that keeps every line but kills one change is not pushed',
  async run(ctx) {
    try {
      const read = async (name: string, says: (n: number) => string | null) => {
        const asks: ReadAsk[] = [], reasons: Array<string | undefined> = [];
        const r = await exerciseSameLineCombine(ctx, name, 'const x = 2; // 설명', {
          brain: () => async (_path, _text, _cwd, context) => { reasons.push(context); return 'const x = 2; // 설명\n'; },
          secondRead: async ask => { asks.push(ask); return says(asks.length); },
        });
        return { ...r, asks, reasons };
      };
      const kept = await read('kept', () => null);
      assert.equal(kept.result.outcome, 'merged'); assert.equal(kept.asks.length, 1);
      assert.match(kept.asks[0]!.own, /\+const x = 2;/u); assert.match(kept.asks[0]!.main, /\+const x = 1; \/\/ 설명/u); assert.match(kept.asks[0]!.solved, /\+const x = 2; \/\/ 설명/u);
      assert.ok(kept.remoteHead !== kept.head);

      // the first answer is dead code: the next brain is asked, and is told why
      const second = await read('second', n => n === 1 ? 'the old return stands in front' : null); // not-policy: the first reading refuses
      assert.equal(second.result.outcome, 'merged'); assert.equal(second.asks.length, 2);
      assert.ok(second.reasons[1]?.includes('the old return stands in front'), `the reason goes along: ${second.reasons[1]}`);

      const never = await read('never', () => 'the old return stands in front');
      assert.ok(never.result.outcome !== 'merged'); assert.equal(never.remoteHead, never.head, 'nothing is pushed');
      assert.match(String(never.result.detail), /not-kept the old return/u);

      // the types of the solved tree: a new error or a check that did not run keeps the head where it was
      for (const [name, types, wanted] of [['typed', { ok: true, why: '' }, true], ['mistyped', { ok: false, why: 'Expected 3 arguments, but got 2.' }, false], ['untyped', { ok: false, unmeasured: true, why: 'did not run' }, false]] as const) {
        const t = await exerciseSameLineCombine(ctx, name, 'const x = 2; // 설명', { typesHere: () => types });
        assert.equal(t.result.outcome === 'merged', wanted, name); assert.equal(t.remoteHead !== t.head, wanted, name);
      }
      ctx.recorder.event('clash-second-read', { asks: second.asks.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
  },
}, {
  id: 'CLASH-NAMED-LINES', title: 'A lost comment goes when another brain answers for it; a lost condition never does',
  async run(ctx) {
    try {
      const run = async (name: string, answer: string, says: string | null, more: { theirs?: string } = {}) => {
        const asked: Array<{ solver: string; lines: readonly string[] }> = [];
        const r = await exerciseSameLineCombine(ctx, name, answer, { namedLines: async (o, lines) => { asked.push({ solver: o.solver, lines }); return says; } }, more.theirs);
        const receipt = r.result.receiptPath ? readFileSync(r.result.receiptPath, 'utf8') : '';
        return { ...r, asked, receipt };
      };
      const comment = '// the reason stands here\nconst x = 1; // 설명';
      const stands = await run('stands', 'const x = 2; // 설명', null, { theirs: comment });
      assert.equal(stands.result.outcome, 'merged', JSON.stringify(stands.result)); assert.ok(stands.remoteHead !== stands.head);
      assert.deepEqual(stands.asked.map(a => a.lines), [['// the reason stands here']]);
      assert.match(stands.receipt, /"gone":\s*\[\s*"\/\/ the reason stands here"/u);

      const missed = await run('missed', 'const x = 2; // 설명', 'a lost line is missed: the reason', { theirs: comment });
      assert.ok(missed.result.outcome !== 'merged'); assert.equal(missed.remoteHead, missed.head, 'nothing is pushed');

      // a line that decides is not even asked about
      const decides = await run('decides', 'const x = 2; // 설명', null, { theirs: "if (process.argv[2]) throw Error('stop here now');\nconst x = 1; // 설명" });
      assert.ok(decides.result.outcome !== 'merged'); assert.equal(decides.remoteHead, decides.head); assert.equal(decides.asked.length, 0);
      ctx.recorder.event('clash-named-lines', { asked: stands.asked.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
  },
}, {
  id: 'CLASH-HEARS-EVERY-REFUSAL', title: 'A brain asked again hears why each answer before it was refused, also when the brain in between was away',
  async run(ctx) {
    try {
      const heard: string[] = [], answers = ['const x = 2; // other\n', 'const x = 1; // 설명\n', 'const x = 2; // 설명\n'];
      const r = await exerciseSameLineCombine(ctx, 'heard', '', { secondRead: async () => null,
        brain: name => name === 'hard' ? null : async (_path, _text, _cwd, context) => { heard.push(context ?? ''); return answers[heard.length - 1] ?? 'const x = 2;\n'; } });
      assert.equal(r.result.outcome, 'merged', JSON.stringify(r.result)); assert.equal(heard.length, answers.length);
      assert.doesNotMatch(heard[0]!, /refused/u);
      assert.match(JSON.stringify(r.result), /"refused":\["door=revert-suspect[^\]]*difficulty=one-side/u, 'the receipt of the solved clash keeps both reasons');
      const last = heard.at(-1)!;
      assert.match(last, /- revert-suspect [^\n]*설명/u, `its own refusal, with the line: ${last}`); assert.match(last, /- one-side/u, 'the refusal of the other brain');
      assert.doesNotMatch(last, /unavailable/u, 'a brain that was away is no refusal');
      ctx.recorder.event('clash-hears-every-refusal', { asked: heard.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
  },
}, {
  id: 'CLASH-NAMES-ONLY-DECLARED', title: 'Two lists of names may become one line only when every line and every name of both sides is there',
  async run(ctx) {
    try {
      let n = 0;
      const imp = (...names: string[]): string => `import { ${names.join(', ')} } from './handles.js';`;
      const run = (base: string, own: string, theirs: string, answer: string) => exerciseSameLineCombine(ctx, `names-${n++}`, '', { secondRead: async () => null, brain: () => async () => `${answer}\n` }, theirs, { base, own });
      const base = imp('tabs'), own = `${imp('origin', 'tabs')}\nkeep(origin);`, theirs = `${imp('tabs', 'redactDetails')}\nhide(redactDetails);`, both = imp('origin', 'tabs', 'redactDetails');
      const all = await run(base, own, theirs, `${both}\nkeep(origin);\nhide(redactDetails);`);
      assert.equal(all.result.outcome, 'merged', JSON.stringify(all.result)); assert.notEqual(all.remoteHead, all.head);

      const refused: [why: string, base: string, own: string, theirs: string, answer: string][] = [
        ["main's name is gone", base, own, theirs, `${imp('origin', 'tabs')}\nkeep(origin);\nhide(redactDetails);`],
        ["the branch's name is gone", base, own, theirs, `${imp('tabs', 'redactDetails')}\nkeep(origin);\nhide(redactDetails);`],
        ["main's other line is gone", base, own, theirs, `${both}\nkeep(origin);`],
        ["the branch's other line is gone", base, own, theirs, `${both}\nhide(redactDetails);`],
        ['the value came back as a type', base, own, theirs, `${imp('origin', 'tabs')}\nimport type { redactDetails } from './handles.js';\nkeep(origin);\nhide(redactDetails);`],
        ['a list of rights', "const ALLOWED = ['a', 'b'];", "const ALLOWED = ['a', 'b', 'c'];", "const ALLOWED = ['x', 'a', 'b'];", "const ALLOWED = ['x', 'a', 'b', 'c'];"],
        ['a check', 'const may = own && here;', 'const may = own && here && late;', 'const may = allowed && own && here;', 'const may = allowed && own && here && late;'],
      ];
      for (const [why, ...sides] of refused) {
        const r = await run(...sides);
        assert.notEqual(r.result.outcome, 'merged', `${why}: ${JSON.stringify(r.result)}`); assert.equal(r.remoteHead, r.head, why);
      }
      ctx.recorder.event('clash-names-only-declared', { refused: refused.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
  },
}, {
  id: 'CLASH-BLOCK-ASKED-AGAIN', title: 'A block that lost a line is asked again with that line named, and only that block',
  async run(ctx) {
    try {
      const policy = loadSmartMergeGraphPolicy(), filler = Array.from({ length: 300 }, (_, i) => `const line${i} = ${i};`).join('\n'); // not-policy: long enough for block by block
      const block = (n: string): string => ['<<<<<<< HEAD', `const ${n} = pick(own, 5);`, `log(${n});`, '||||||| base', `const ${n} = pick(5);`, '=======', `const ${n} = pick(5, now);`, `ring(${n});`, '>>>>>>> main'].join('\n');
      const right = (n: string): string => `const ${n} = pick(own, 5, now);\nlog(${n});\nring(${n});`;
      const file = [block('first'), filler, block('second'), ''].join('\n');
      const run = async (answers: Record<string, string[]>, never = false) => {
        const asked: Array<{ n: string; prompt: string }> = [], brain = doorResolveWith(policy, { complete: async (_: string, prompt: string) => {
          const n = /<<<<<<< HEAD\nconst (\w+)/u.exec(prompt)![1]!, turn = asked.filter(a => a.n === n).length; asked.push({ n, prompt });
          const text = never ? undefined : answers[n]![Math.min(turn, answers[n]!.length - 1)]!; // not-policy: the last answer repeats
          if (text === undefined || text === 'busy') throw new Error('503');
          return { text, model: 'sim' };
        } } as never);
        return { asked, out: await brain('src/a.ts', file, ctx.universeRoot, 'context') };
      };

      const done = [right('first'), filler, right('second'), ''].join('\n');
      const once = await run({ first: [right('first')], second: [right('second').replace('\nring(second);', ''), right('second')] });
      assert.equal(once.out, done);
      assert.deepEqual(once.asked.map(a => a.n), ['first', 'second', 'second'], 'the first block is not written again');
      assert.match(once.asked[2]!.prompt, /is missing: ring\(second\);/u); // not-policy: the third question

      // a brain that was busy once is asked again, one that is always busy leaves the file to the next brain
      assert.equal((await run({ first: ['busy', right('first')], second: [right('second')] })).out, done);
      await assert.rejects(run({ first: [] }, true), /503/u);

      // a brain that never gets it right is asked a set number of times, and its answer goes to the guards of the whole file
      const wrong = await run({ first: ['const first = pick(5);'], second: [right('second')] });
      assert.equal(wrong.asked.filter(a => a.n === 'first').length, policy.llm.blockTries);
      assert.ok(wrong.out!.startsWith('const first = pick(5);'));
      ctx.recorder.event('clash-block-asked-again', { tries: policy.llm.blockTries });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
  },
}];
