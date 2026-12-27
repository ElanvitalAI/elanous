import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { secondRead, type ReadAsk } from '../../../land-graph/smart-merge/second-read.js';
import { exerciseSameLineCombine } from '../ops/smart-merge-revert-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ask: ReadAsk = { path: 'src/example.ts', solver: 'solver', own: '@@ -1 +1 @@\n-old\n+branch\n', main: '@@ -1 +1 @@\n-old\n+main\n', solved: '+branch\n+main\n' };

/** The reader is real; the second brain's answers are deterministic so the scene is repeatable without a relay. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-READER-REFUSES-ONLY-A-LOSS', title: 'Only a named behavioural loss refuses an ordinary merge',
  async run(ctx) {
    const failures: string[] = [];
    const check = async (name: string, f: () => Promise<void>) => {
      try { await f(); } catch (e) { failures.push(`${name}: ${String((e as Error).message ?? e)}`); }
    };
    for (const [id, remark] of [['48430', 'adds no effective check; the later unconditional check rejects the same'], ['49839', 'the inner check is redundant']] as const) {
      await check(id, async () => {
        const turns: unknown[] = [];
        const run = await exerciseSameLineCombine(ctx, `repeat-${id}`, 'const x = 2; // 설명', {
          secondRead: o => secondRead(o, [async () => `LOST: ${remark}`]),
          turn: t => { turns.push(t); },
        });
        assert.equal(run.result.outcome, 'merged');
        const receipt = run.result.receiptPath ? readFileSync(run.result.receiptPath, 'utf8') : '';
        assert.match(receipt, /"noted"/u); assert.ok(receipt.includes(remark));
        assert.match(JSON.stringify(turns), /"noted"/u); assert.ok(JSON.stringify(turns).includes(remark));
      });
    }
    for (const [id, reason] of [
      ['54575', 'main; when undo is requested after the continue; undo no longer runs instead'],
      ['51071', 'branch; when a test was already saved; the missing saved field makes the test run again instead'],
      ['free words', "main's undo no longer runs when the run is cut off; the file stays locked"],
      ['comment', 'main; when the action is requested; the commented-out call does not run instead'],
    ] as const) await check(id, async () => {
      const result = await secondRead(ask, [async () => `LOST: ${reason}`]);
      assert.ok(result, 'a named loss must be refused');
      assert.ok(result.includes(reason));
    });
    await check('ordinary incomplete LOST', async () => {
      assert.equal(await secondRead(ask, [async () => 'LOST: no longer works']), null);
    });
    for (const path of ['src/permissions.ts', 'src/money.ts', 'src/secrets.ts', 'src/delete.ts']) await check(path, async () => {
      assert.ok(await secondRead({ ...ask, path, guarded: true }, [async () => 'LOST: the inner check is redundant']), 'guarded files must not relax incomplete LOST');
      assert.ok(await secondRead({ ...ask, path, guarded: true }, [async () => 'LOST: main; when deletion is requested; the operation no longer runs instead']));
      assert.match((await secondRead({ ...ask, path, guarded: true }, [async () => 'perhaps'])) ?? '', /needs a reader/u);
    });
    await check('free-form incomplete remark is noted', async () => {
      const remark = 'This fallback is never needed because the previous check already returns the same result';
      let calls = 0; const turns: unknown[] = [];
      const run = await exerciseSameLineCombine(ctx, 'free-form-repeat', 'const x = 2; // 설명', {
        secondRead: o => secondRead(o, [async () => ++calls === 1 ? `LOST: ${remark}` : JSON.stringify({ side: null, input: null, instead: null, certainty: 'clear' })]),
        turn: t => { turns.push(t); },
      });
      assert.equal(run.result.outcome, 'merged');
      assert.ok(readFileSync(run.result.receiptPath!, 'utf8').includes(remark));
      assert.ok(JSON.stringify(turns).includes(remark));
    });
    await check('ambiguous loss is refused', async () => {
      assert.ok(await secondRead(ask, [async () => 'LOST: the check is redundant but a path may be affected']));
    });
    await check('unreadable', async () => {
      assert.match((await secondRead(ask, [async () => 'perhaps'])) ?? '', /needs a reader/u);
    });
    ctx.recorder.event('clash-reader-refuses-only-a-loss', { failures: failures.length });
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
