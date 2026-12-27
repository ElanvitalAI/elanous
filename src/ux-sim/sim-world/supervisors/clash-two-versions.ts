import assert from 'node:assert/strict';
import { BRANCH_RED, SIDES_CLASH } from '../../../land-graph/smart-merge/body.js';
import { joinNames } from '../../../land-graph/smart-merge/clash-faults.js';
import { causeOf } from '../../../land-graph/smart-merge/clash-hour.js';
import { exerciseSameLineCombine } from '../ops/smart-merge-revert-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type Turn = { brain: string; shown: string; answer: string; refused?: string };
/** One clash of one file; the brains answer in turn from `answers` (the last one again when they run out). */
const solve = async (ctx: Parameters<SimWorldScenario['run']>[0], name: string, sides: { base: string; own: string; main: string }, answers: string[]) => {
  const shown: string[] = [], turns: Turn[] = [], rows: Array<{ why?: string }> = [];
  const r = await exerciseSameLineCombine(ctx, name, answers.at(-1) ?? '', {
    brain: () => async (_p, _t, _c, context) => { shown.push(context ?? ''); return `${answers[Math.min(shown.length, answers.length) - 1]}\n`; },
    secondRead: async () => null, turn: t => { turns.push(t); }, handoff: row => { rows.push(row as { why?: string }); },
  }, sides.main, { base: sides.base, own: sides.own });
  return { ...r, shown, turns, rows };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-TWO-VERSIONS-ONE-LINE', title: 'Two versions of one line get one line: the device writes it, or the brain gets one order, never two opposite ones',
  async run(ctx) {
    try {
      // ① both sides add a name to one plain list, at the same place: the device writes the list with both, and no brain is asked (#51873)
      const list = { base: "const PARAMS = ['hq', 'fleet'] as const;", own: "const PARAMS = ['hq', 'fleet', 'p0'] as const;", main: "const PARAMS = ['hq', 'fleet', 'front'] as const; // front waits alone" };
      assert.equal(joinNames(list.base, list.own, list.main), "const PARAMS = ['hq', 'fleet', 'front', 'p0'] as const; // front waits alone");
      const joined = await solve(ctx, 'joined', list, ["const PARAMS = ['hq', 'fleet', 'front'] as const; // front waits alone"]);
      assert.equal(joined.result.outcome, 'merged', JSON.stringify(joined.result)); assert.equal(joined.shown.length, 0, 'no brain is asked for a line the device can write');
      assert.ok(joined.remoteHead !== joined.head);

      // ② a list named for a right is not joined by the device and stays word for word: the answer that mixes both is refused, nothing is pushed
      const right = { base: "const ALLOWED_ROLES = ['admin'] as const;", own: "const ALLOWED_ROLES = ['admin', 'guest'] as const;", main: "const ALLOWED_ROLES = ['admin', 'auditor'] as const;" };
      assert.equal(joinNames(right.base, right.own, right.main), undefined);
      const guarded = await solve(ctx, 'right', right, ["const ALLOWED_ROLES = ['admin', 'auditor', 'guest'] as const;"]);
      assert.ok(guarded.result.outcome !== 'merged', JSON.stringify(guarded.result)); assert.equal(guarded.remoteHead, guarded.head, 'a right main rewrote is not mixed by anybody');
      assert.match(String(guarded.result.detail), /must stay word for word/u);

      // ③ no joined line exists (both rewrote the same word): the first brain already gets ONE order with both lines, and after a refusal neither line is ordered in or out
      const word = { base: 'const wait = seconds(10);', own: 'const wait = seconds(20);', main: 'const wait = seconds(30); // tuned' };
      const one = await solve(ctx, 'one-order', word, ['const wait = seconds(30); // tuned', 'const wait = seconds(20); // tuned']);
      assert.match(one.shown[0] ?? '', /two versions of ONE line[\s\S]*the PR has: const wait = seconds\(20\);\n {2}main has: const wait = seconds\(30\); \/\/ tuned\n {2}write one line that carries both changes/u);
      assert.ok(one.shown.length >= 2, JSON.stringify(one.result));
      assert.doesNotMatch(one.shown[1]!, /must contain each of these lines[^]*\nconst wait = seconds\(20\);\n/u, 'the pair is one order, not a line to contain');
      assert.match(one.shown[1]!, /two versions of ONE line/u);
      // the turns of a replay: what was shown, what came back, why it was not taken
      assert.equal(one.turns[0]?.answer.trim(), 'const wait = seconds(30); // tuned'); assert.match(one.turns[0]?.refused ?? '', /one-side/u); assert.equal(one.turns[0]?.shown, one.shown[0]);
      ctx.recorder.event('clash-two-versions', { brainsForAList: joined.shown.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
  },
}, {
  id: 'CLASH-BRANCH-EDITS-WHAT-MAIN-REMOVED', title: 'A branch that rewrites lines main removed ends after two opposite refusals, with both sides named for its repair',
  async run(ctx) {
    try {
      const sides = { base: 'const x = 1;\noldCall(value, 1);', own: 'const x = 1;\noldCall(value, 2);', main: 'const x = 1; // 설명' };
      const r = await solve(ctx, 'removed', sides, ['const x = 1; // 설명\noldCall(value, 2);', 'const x = 1; // 설명\n// the call is gone']);
      assert.equal(r.result.cls, SIDES_CLASH, JSON.stringify(r.result)); assert.notEqual(r.result.cls, BRANCH_RED);
      assert.equal(r.shown.length, 2, 'two answers, refused for opposite reasons about one line, end it: no second round of three brains'); assert.equal(r.remoteHead, r.head, 'nothing is pushed');
      assert.match(String(r.result.detail), /the branch changes lines that main removed[\s\S]*oldCall\(value, 2\);/u);
      assert.match(r.rows[0]?.why ?? '', /branch-edits-what-main-removed[\s\S]*oldCall\(value, 2\);/u, 'the repair row carries both sides');
      assert.equal(causeOf(String(r.result.detail)), 'the branch changes lines main removed');
      // a line main removed that the branch left alone is no such clash: the brains are asked as before
      const plain = await solve(ctx, 'plain', { base: 'const x = 1;\noldCall(value, 1);', own: 'const x = 2;\noldCall(value, 1);', main: 'const x = 1; // 설명' }, ['const x = 2; // 설명']);
      assert.equal(plain.result.outcome, 'merged', JSON.stringify(plain.result)); assert.ok(plain.shown.length > 0);
      // main wrote another form of the line in its place: the two can become one line, so a brain is asked (CLASH-LINE-TAKES-ALL's first clash)
      const form = await solve(ctx, 'form', { base: 'alpha beta', own: 'alpha author beta', main: 'alpha main fix beta' }, ['alpha author main fix beta']);
      assert.notEqual(form.result.cls, SIDES_CLASH, JSON.stringify(form.result)); assert.ok(form.shown.length > 0);
      ctx.recorder.event('clash-branch-edits-removed', { brains: r.shown.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e)); }
  },
}];
