import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { causeOf } from '../../../land-graph/smart-merge/clash-hour.js';
import { loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { parseSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/plan.js';
import { serverBrains, type RelayFacts } from '../../../land-graph/smart-merge/server-brains.js';
import { lostToLimit } from '../../../land-graph/smart-merge/head-move.js';
import { failureText, testsBeforeMerge } from '../../../land-graph/smart-merge/tests-here.js';
import { BRANCH_RED } from '../../../land-graph/smart-merge/body.js';
import { exerciseSameLineCombine } from '../ops/smart-merge-revert-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY = resolve(import.meta.dir, '../../../../graphs/policies/smart-merge-graph.yaml');
const CLASH = '<<<<<<< a\n1\n=======\n2\n>>>>>>> b\n';
const frames = (backend: string, text: string): Response => new Response([{ admitted: { backend, ref: 'sim', waitedMs: 0 } }, { event: { type: 'text', delta: text } }, { done: {} }].map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
/** `paid` costs money for each answer, as llm/mix.yaml and the catalog say of it; the others are subscriptions. */
const facts: RelayFacts = backend => ({ route: backend === 'paid' ? 'or-hydrogen' : backend, credit: backend === 'paid' });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-THIRD-BRAIN-IS-ASKED', title: 'The third brain of a clash has a backend: the paid one inside a batch with a limit, else another one, named',
  async run(ctx) {
    const before = process.env.ELANOUS_BRAIN_RELAY_TOKEN; process.env.ELANOUS_BRAIN_RELAY_TOKEN ??= 'key-of-this-server';
    let opens: 'refuse' | 'open' = 'refuse', spent = 0, opener = ''; // not-policy: the fixture relay's switch and its count of paid answers
    const capped = new Set<string>(), seen: string[] = [], lengths: Array<number | undefined> = [];
    const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) { // not-policy: any free port
      const path = new URL(req.url).pathname, bearer = req.headers.get('authorization')?.slice(7) ?? '', body = await req.json() as { backend?: string; limit?: number; route?: string; goals?: unknown[]; capsule?: string; options?: { maxTokens?: number } };
      if (path.endsWith('/batch/open')) {
        opener = body.capsule ?? '';
        seen.push(`open ${body.route} $${body.limit} goals ${body.goals?.length} ${bearer.startsWith('ebp_') ? 'with a pass' : 'with the server key'}`);
        return opens === 'open' ? Response.json({ batch: 'b1', backend: 'paid', pass: `ebp_${'p'.repeat(43)}` }) : Response.json({ error: { code: 'paid-batch-refused', detail: 'The paid route is not enabled for spots.' } }, { status: 403 }); // not-policy: the relay's own refusal
      }
      if (capped.has(body.backend ?? '')) { seen.push(`${body.backend} capped`); return Response.json({ error: { code: 'payer-at-cap', detail: 'the plan is at its cap' } }, { status: 503 }); } // not-policy: the relay's own answer
      if (path.endsWith('/batch/close')) { seen.push(`close ${bearer.startsWith('ebp_') ? 'with the pass' : 'without a pass'}`); return Response.json({ ok: true }); }
      const paid = bearer.startsWith('ebp_');
      seen.push(`${body.backend}${paid ? ' in the batch' : ''}`);
      if (body.backend === 'paid' && !paid) return Response.json({ error: { code: 'paid-batch-required' } }, { status: 403 }); // not-policy: the relay never answers a paid backend outside a batch
      if (paid) { spent += 1; lengths.push(body.options?.maxTokens); }
      return frames(body.backend!, 'both\n');
    } });
    try {
      const policy = loadSmartMergeGraphPolicy(), env = { ELANOUS_BRAIN_RELAY_URL: `http://127.0.0.1:${relay.port}` };
      // ① three names and two backends do not load: the refusal names the brain that would never be asked
      const short = readFileSync(POLICY, 'utf8').replace(/^(\s*relay_brains:).*$/mu, '$1 [agy, codex]');
      assert.throws(() => parseSmartMergeGraphPolicy(short), /relay_brains names 2 backend\(s\) for 3 brains: «hard» has none/u);
      assert.equal(policy.llm.relayBrains.length, policy.llm.brains.length, 'the shipped policy names a backend for every brain');
      assert.ok(policy.llm.relayPaidBatchUsd > 0 && policy.llm.relayBrainElse, 'the paid backend has a dollar limit and a backend that stands in');
      const hard = policy.llm.brains.at(-1)!;

      // ② the relay opens no batch (the switch is off at HQ): the backend is named, and the other one answers as a try of its own
      const off = serverBrains(policy, undefined, env, facts);
      assert.equal(await off.brain(hard, ['src/a.ts'])!('src/a.ts', CLASH, '/', ''), 'both\n');
      assert.deepEqual(seen.splice(0), [`open or-hydrogen $${policy.llm.relayPaidBatchUsd} goals 1 with the server key`, policy.llm.relayBrainElse]);
      assert.match(off.notes().join(), /paid is off \(the relay opened no batch: The paid route is not enabled for spots\.\): codex answered in its place/u);
      await off.brain(hard, ['src/a.ts'])!('src/a.ts', CLASH, '/', '');
      assert.deepEqual(seen.splice(0), [policy.llm.relayBrainElse], 'one refusal is enough: the relay is not asked for a batch a second time in one solve');
      await off.close(); assert.deepEqual(seen.splice(0), [], 'no batch, nothing to give back');

      // ③ the relay opens a batch: the paid backend answers with the pass of the batch, never with the server's key, and the pass goes back
      opens = 'open';
      const on = serverBrains(policy, undefined, env, facts, 52210); // not-policy: a pull request's number
      assert.equal(await on.brain(hard, ['src/a.ts'])!('src/a.ts', CLASH, '/', ''), 'both\n');
      assert.deepEqual(seen.splice(0), [`open or-hydrogen $${policy.llm.relayPaidBatchUsd} goals 1 with the server key`, 'paid in the batch']);
      assert.match(opener, /^clash-pr52210-\d+$/u, 'the money ledger names the pull request');
      assert.equal(spent, 1); assert.deepEqual(on.notes(), [], 'nobody stood in');
      // the relay holds money for the longest answer allowed: without a length it held a whole window, more than the batch, and refused every paid turn (12-26 03:19, batch 17845ae5)
      assert.ok(typeof lengths[0] === 'number' && lengths[0] >= 4_000 && lengths[0] <= 32_000, `a paid ask carries its answer length: ${lengths[0]}`);
      // the first two names are not paid, and a second reading never is
      await on.brain(policy.llm.brains[0]!, ['src/a.ts'])!('src/a.ts', CLASH, '/', '');
      assert.deepEqual(seen.splice(0), [policy.llm.relayBrains[0]!]);
      await on.close(); assert.deepEqual(seen.splice(0), ['close with the pass']);
      assert.deepEqual(on.notes(), [`paid batch b1: at most $${policy.llm.relayPaidBatchUsd}, counted by the relay`], 'the batch is named, so its dollars can be read at HQ');

      // ④ a guarded file never leaves the guarded list: its last backend answers for the third name, and no batch is opened for it
      const guarded = serverBrains(policy, undefined, env, facts);
      await guarded.brain(hard, ['src/vault/secrets.ts'])!('src/vault/secrets.ts', CLASH, '/', '');
      assert.deepEqual(seen.splice(0), [policy.llm.relayBrainsGuarded.at(-1)!]); assert.equal(spent, 1);

      // ⑤ a server without the relay's address: the refusal carries its reason, and the hour's line still counts it as «no brain answered»
      const lost = serverBrains(policy, undefined, {}, facts);
      if (lost.brain(hard, ['src/a.ts']) === null) { // a server that has an address of its own in its home asks it: nothing to see here then
        assert.match(lost.away(hard, ['src/a.ts']), /^unavailable: this server has no address of the relay for paid$/u);
        assert.equal(causeOf(`LLM could not resolve: src/a.ts (door=503 · hard=${lost.away(hard, ['src/a.ts'])})`), 'no brain answered');
      }
      // ⑥ the plan of the first brain is at its cap: another backend answers in its place at once, it is named, and it is not asked again in this solve
      capped.add(policy.llm.relayBrains[0]!);
      const full = serverBrains(policy, undefined, env, facts), first = full.brain(policy.llm.brains[0]!, ['src/a.ts'])!;
      assert.equal(await first('src/a.ts', CLASH, '/', ''), 'both\n'); await first('src/a.ts', CLASH, '/', '');
      assert.deepEqual(seen.splice(0), [`${policy.llm.relayBrains[0]} capped`, policy.llm.relayBrainElse, policy.llm.relayBrainElse]);
      assert.match(full.notes().join(), /is off \(.*cap.*\): codex answered in its place/u);
      // the stand-in's own plan is at its cap too: nobody answers, and no note says that somebody did
      capped.add(policy.llm.relayBrainElse); const none = serverBrains(policy, undefined, env, facts);
      await assert.rejects(async () => { await none.brain(policy.llm.brains[0]!, ['src/a.ts'])!('src/a.ts', CLASH, '/', ''); }, /cap/u);
      assert.deepEqual(seen.splice(0), [`${policy.llm.relayBrains[0]} capped`, `${policy.llm.relayBrainElse} capped`]); assert.deepEqual(none.notes(), []);
      await assert.rejects(async () => { await none.brain(policy.llm.brains[0]!, ['src/a.ts'])!('src/a.ts', CLASH, '/', ''); }, /is off \(.*cap.*\), and codex too/u);
      assert.deepEqual(seen.splice(0), [], 'both are away: asked once each in one solve');
      // ⑦ the paid backend's plan is at its cap inside an open batch: another one answers, named
      capped.clear(); capped.add('paid'); const dear = serverBrains(policy, undefined, env, facts);
      assert.equal(await dear.brain(hard, ['src/a.ts'])!('src/a.ts', CLASH, '/', ''), 'both\n');
      assert.deepEqual(seen.splice(0).slice(1), ['paid capped', policy.llm.relayBrainElse]); assert.match(dear.notes().join(), /paid is off \(.*cap.*\): codex answered in its place/u);
      // ⑧ CLASH-SAME-BRAIN-READS-IN-NEW-TALK: the stand-in solved it and no other free brain answers: it reads its own answer in a new conversation, named
      capped.clear(); capped.add(policy.llm.relayBrains[0]!); const alone = serverBrains(policy, undefined, env, facts);
      await alone.brain(policy.llm.brains[0]!, ['src/a.ts'])!('src/a.ts', CLASH, '/', '');
      const read = await alone.namedLines({ path: 'src/a.ts', solver: policy.llm.brains[0]!, own: '+1\n', main: '+2\n', solved: '' }, ['1']);
      assert.doesNotMatch(read ?? '', /nobody else could check it/u);
      assert.match(alone.notes().join(), /codex read the lost lines in a new conversation, the same as the solver/u);
      // ⑨ every free backend is away: nobody reads, the reason says so with the plans that are away, and such a try is not one of the three
      capped.clear(); for (const x of policy.llm.relayBrains) if (!facts(x)?.credit) capped.add(x); const nobody = serverBrains(policy, undefined, env, facts);
      const unread = await nobody.namedLines({ path: 'src/a.ts', solver: policy.llm.brains[0]!, own: '+1\n', main: '+2\n', solved: '' }, ['1']);
      assert.match(unread ?? '', /nobody else could check it: every free backend is off \(.*cap/u);
      assert.equal(lostToLimit({ why: 'revert-guard', said: unread! }), true, 'such a try is not one of the three');
      capped.clear(); seen.splice(0);
      ctx.recorder.event('clash-third-brain', { paidAnswers: spent, stoodIn: off.notes().length });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
    finally { relay.stop(true); if (before === undefined) delete process.env.ELANOUS_BRAIN_RELAY_TOKEN; }
  },
}, {
  id: 'CLASH-BRANCH-RED-IS-NOT-A-CLASH', title: 'Tests red on the branch before any merge go to its repair with their text, and no brain is asked',
  async run(ctx) {
    try {
      const solve = async (name: string, red: { red: string[]; text: string } | null) => {
        let brains = 0, asked = 0; const rows: Array<{ why?: string }> = [];
        const r = await exerciseSameLineCombine(ctx, name, 'const x = 2; // 설명', {
          brain: () => { brains += 1; return async () => 'const x = 2; // 설명\n'; },
          testsBefore: o => { asked += 1; assert.match(o.head, /^[0-9a-f]{40}$/u); return red; }, handoff: row => { rows.push(row as { why?: string }); },
        });
        return { ...r, brains, asked, rows };
      };
      const red = await solve('red', { red: ['adds two'], text: 'error: expect(received).toBe(expected)\nExpected: 2\nReceived: 3\n(fail) adds two' });
      assert.equal(red.result.cls, BRANCH_RED, JSON.stringify(red.result));
      assert.equal(red.brains, 0, 'no merge is spent on a branch that is red by itself');
      assert.equal(red.remoteHead, red.head, 'nothing is pushed');
      assert.match(String(red.result.detail), /red at its own head, before any merge: adds two[\s\S]*Expected: 2/u);
      assert.match(red.rows[0]?.why ?? '', /branch-tests-red[\s\S]*Expected: 2/u, 'the repair of the pull request gets the red text');
      assert.equal(causeOf(String(red.result.detail)), 'its own tests were red before the merge');

      // green before the merge: the brains are asked as before, and the question is put once
      const green = await solve('green', null);
      assert.equal(green.result.outcome, 'merged', JSON.stringify(green.result)); assert.equal(green.asked, 1); assert.ok(green.brains > 0); assert.ok(green.remoteHead !== green.head);

      // the question itself: red at the head and green on main is the branch's; red on main too, or a run without an end, says nothing
      const root = join(ctx.universeRoot, `branch-red-${ctx.seed}`), repo = join(root, 'repo'); mkdirSync(root, { recursive: true });
      const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      const commit = (text: string, msg: string) => { writeFileSync(join(repo, 'a.test.ts'), text); git('-C', repo, 'add', '.'); git('-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', msg); return git('-C', repo, 'rev-parse', 'HEAD'); };
      git('init', '-q', repo); const main = commit('// main\n', 'main'), head = commit('// branch\n', 'branch');
      const bun = (names: string[]) => `a.test.ts:\n${names.map(n => `error: expect(received).toBe(expected)\nExpected: 2\nReceived: 3\n(fail) ${n} [1.00ms]`).join('\n')}\n\n 0 pass\n ${names.length} fail\n`;
      const ask = (atHead: string[] | null, atMain: string[]) => testsBeforeMerge(repo, root, cwd => { const names = cwd.endsWith('head-main-tree') ? atMain : atHead; return names === null ? { ok: false, out: 'Killed' } : { ok: !names.length, out: bun(names) }; })({ head, files: ['a.test.ts'], main });
      assert.deepEqual(ask(['adds two', 'old red'], ['old red'])?.red, ['adds two']);
      assert.match(ask(['adds two'], [])!.text, /Expected: 2\nReceived: 3\n\(fail\) adds two/u);
      assert.equal(ask(['old red'], ['old red']), null, 'red on main too is main\'s');
      // main rewrote the same test file after the branch began: the merge may cure it, so it is not called the branch's own
      git('-C', repo, 'checkout', '-q', '--detach', main); const later = commit('// main again\n', 'main again');
      assert.equal(testsBeforeMerge(repo, root, cwd => cwd.endsWith('head-main-tree') ? { ok: true, out: bun([]) } : { ok: false, out: bun(['adds two']) })({ head, files: ['a.test.ts'], main: later }), null);
      assert.equal(ask([], []), null); assert.equal(ask(null, []), null, 'a run that had no end names no test: the merge goes on');
      assert.equal(failureText(`${bun(['one'])}`, ['one']).includes(' 0 pass'), false, 'the text of the failure, not the count at the end');
      ctx.recorder.event('clash-branch-red', { brains: red.brains });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
  },
}, {
  id: 'CLASH-SECOND-TRY-NAMES-THE-LINES', title: 'The try after a refusal is given every lost line and every revived line, whole',
  async run(ctx) {
    try {
      const twice = async (name: string, first: string, second: string, theirs: string | undefined, sides: { base: string; own: string } | undefined) => {
        const heard: Array<string | undefined> = [];
        const r = await exerciseSameLineCombine(ctx, name, second, { brain: () => async (_p, _t, _c, context) => { heard.push(context); return `${heard.length === 1 ? first : second}\n`; } }, theirs, sides);
        return { ...r, heard };
      };
      // twelve long lines of the branch are lost: the old refusal showed 900 characters of them, so the last ones were never named
      const added = Array.from({ length: 12 }, (_, i) => `export const added${i} = 'line ${i} of the branch is long enough that nine such lines fill the nine hundred characters a refusal showed';`); // not-policy: more lines than the old 900 characters held
      const all = `const x = 2; // 설명\n${added.join('\n')}`;
      const lost = await twice('lost', 'const x = 2; // 설명', all, undefined, { base: 'const x = 1;', own: `const x = 2;\n${added.join('\n')}` });
      assert.equal(lost.heard.length, 2, JSON.stringify(lost.result));
      assert.match(lost.heard[1] ?? '', /Your answer must contain each of these lines, exactly as written here:/u);
      for (const line of added) assert.ok(lost.heard[1]!.includes(`\n${line}\n`), `the second try is given the lost line whole: ${line.slice(0, 30)}`); // not-policy: length of a label
      assert.equal(lost.result.outcome, 'merged', JSON.stringify(lost.result)); assert.ok(lost.remoteHead !== lost.head);

      // main took a line out and the first answer has it again: the second try is told which line must not be there
      const base = 'const x = 1;\noldCall(value);';
      const back = await twice('revived', 'const x = 2; // 설명\noldCall(value);', 'const x = 2; // 설명', undefined, { base, own: 'const x = 2;\noldCall(value);' });
      assert.equal(back.heard.length, 2, JSON.stringify(back.result));
      assert.match(back.heard[1] ?? '', /Your answer must not contain these lines, main took them out:\noldCall\(value\);\n/u);
      assert.equal(back.result.outcome, 'merged', JSON.stringify(back.result));
      ctx.recorder.event('clash-second-try-names-lines', { lost: added.length, revived: 1 });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
  },
}];
