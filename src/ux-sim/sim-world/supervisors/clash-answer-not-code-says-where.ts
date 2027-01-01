import assert from 'node:assert/strict';
import { join } from 'node:path';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { clashSolver } from './clash-line-takes-all.js';
import { executeHeadMove, history } from '../../../land-graph/smart-merge/head-move.js';
import type { SmartMergeRunResult } from '../../../land-graph/smart-merge/body.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-ANSWER-NOT-CODE-SAYS-WHERE', title: 'A refused answer tells the next brain where and why',
  async run(ctx) {
    const worlds: GitWorld[] = [], asked: string[] = [];
    let first = '', second = '', calls = 0;
    const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
      const raw = await req.text(), { backend } = JSON.parse(raw) as { backend: string };
      const read = /Two branches changed one file, and a tool merged them/u.test(raw);
      if (!read) asked.push(raw);
      const answer = read ? 'KEPT' : calls++ === 0 ? first : second;
      return new Response([{ admitted: { backend } }, { event: { type: 'text', delta: answer } }, { done: true }].map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    } });
    const solve = clashSolver(join(ctx.universeRoot, `answer-${ctx.seed}`), relay.port!, worlds);
    const file = 'src/example.ts';
    const source = (words: string, close = true) => `export function value() {\n  return '${words}';\n${close ? '}\n' : ''}`;
    const full = source('alpha author main fix beta');
    const run = async (n: number, bad: string, close = true) => {
      first = bad; second = source('alpha author main fix beta', close); calls = 0; asked.length = 0;
      return solve(n, { [file]: source('alpha beta', close) }, { [file]: source('alpha author beta', close) }, { [file]: source('alpha main fix beta', close) });
    };
    try {
      const missing = await run(1, source('alpha author main fix beta', false));
      assert.equal(missing.result?.outcome, 'merged', JSON.stringify(missing.result));
      assert.ok(asked.length >= 2 && /not valid code at line \d+: .+ ·/u.test(asked[1]!), 'the next question contains the parser message and line');
      assert.match(missing.receipt!.mainPatch, /alpha author main fix beta/u);
      const result = missing.result as SmartMergeRunResult, root = join(ctx.universeRoot, 'head-move');
      await executeHeadMove(root, { number: 1, head: result.headBefore! } as never, 1, () => 1,
        async () => ({ ...result, headAfter: 'b'.repeat(40) }), () => true);
      assert.match(history(root).at(-1)?.said ?? '', /not valid code at line \d+:/u);
      const mark = await run(2, `<<<<<<< ours\n${full}`);
      assert.equal(mark.result?.outcome, 'merged', JSON.stringify(mark.result));
      assert.match(asked[1]!, /conflict marks left at line 1/u);
      const empty = await run(3, '');
      assert.equal(empty.result?.outcome, 'merged', JSON.stringify(empty.result));
      assert.match(asked[1]!, /empty answer/u);
      const broken = await run(4, source('alpha author main fix beta', false), false);
      assert.equal(broken.result?.outcome, 'merged', JSON.stringify(broken.result));
      assert.equal(calls, 1, 'the broken main is decided by the checker without refusing syntax');
      assert.match(JSON.stringify(broken.receipt), /syntax check deferred/u);
      const fenced = await run(5, `Here is the resolution.\n\`\`\`ts\n${full}\`\`\`\n`);
      assert.equal(fenced.result?.outcome, 'merged', JSON.stringify(fenced.result));
      assert.equal(calls, 1, 'a single valid fenced answer needs no retry');
      // The relay enters the shipped doorResolveWith, even for a path with no syntax parser.
      const shell = 'example.sh', sh = (v: string) => `printf '%s' '${v}'\n`;
      first = `\`\`\`sh\n${sh('alpha author main fix beta')}\`\`\`\n`; second = sh('alpha author main fix beta'); calls = 0; asked.length = 0;
      const noParser = await solve(6, { [shell]: sh('alpha beta') }, { [shell]: sh('alpha author beta') }, { [shell]: sh('alpha main fix beta') });
      assert.equal(noParser.result?.outcome, 'merged', JSON.stringify(noParser.result));
      assert.equal(calls, 1, 'the fenced answer was accepted on the first question');
      assert.match(noParser.receipt!.mainPatch, /alpha author main fix beta/u);
      assert.doesNotMatch(noParser.receipt!.mainPatch, /```/u, 'fence lines never reach the merged file');
      ctx.recorder.event('clash-answer-not-code-says-where', { syntax: 1, marker: 1, empty: 1, brokenMain: 1 });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { relay.stop(true); for (const w of worlds) w.dispose(); }
  },
}];
