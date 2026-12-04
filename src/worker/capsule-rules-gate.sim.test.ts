// CAPSULE-RULES-GATE-BEFORE-PR sim pack (fleet 12-04: capsule PRs RED in pregate on rules-and-ratchets). Literal expectations.
//   R1 green head → nothing fixed, nothing pushed
//   R2 diff-check whitespace ⊕ NUMGUARD red → the land autofix fixers edit exactly those lines → one commit → rerun green → plain push
//   R3 a red the fixers do not know (another failing test) → nothing written, nothing pushed · «rules-gate red: … not mechanical»
//   R4 a rules test that never ran (no failing test, exit 1) → «unmeasured», never blocks · policy literals from the repo YAML
//   R5 the end carries the line: a done reply keeps its CHILD_RESULT line last · green changes nothing
import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { capsuleRulesGate, endAfterRulesGate, loadRulesGatePolicy, type RulesGateOps } from './capsule-rules-gate.js';

const TREE = resolve(import.meta.dir, '..', '..');
const POLICY = loadRulesGatePolicy(join(TREE, 'graphs', 'policies', 'worker-fleet.yaml'));

const BEFORE = ['export const f = () => {', '  const graceMs = 5000;', '  const a = 1;   ', '  return a + graceMs;', '};', ''].join('\n');
const DIFF = ['diff --git a/src/worker/x.ts b/src/worker/x.ts', 'new file mode 100644', '--- /dev/null', '+++ b/src/worker/x.ts', '@@ -0,0 +1,5 @@',
  ...BEFORE.split('\n').slice(0, 5).map((l) => `+${l}`)].join('\n');
const numguardRed = (name: string, item: string) => [
  'error: expect(received).toEqual(expected)', '', '  [', `+   "${item}",`, '  ]', '', '- Expected  - 0', '+ Received  + 1', '',
  `(fail) ${name} [12.00ms]`, '', ' 41 pass', ' 1 fail'].join('\n');

/** A checkout whose rules step reads its own files: diff-check = trailing blanks · NUMGUARD = the bound without a source line above. */
function checkout(start: string, testOut?: { code: number; out: string }) {
  const files: Record<string, string> = { 'src/worker/x.ts': start };
  const calls: string[] = [];
  let commits = 0;
  const ops: RulesGateOps = {
    git(args) {
      calls.push(args.filter((a) => !a.startsWith('user.')).join(' ').replace(/ -m [\s\S]*/, ' -m …'));
      const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
      if (args[0] === 'merge-base') return ok('base0\n');
      if (args[0] === 'diff' && args[1] === '--check') {
        const bad = files['src/worker/x.ts']!.split('\n').findIndex((l) => /[ \t]+$/.test(l));
        return bad < 0 ? ok() : { status: 2, stdout: `src/worker/x.ts:${bad + 1}: trailing whitespace.\n+${files['src/worker/x.ts']!.split('\n')[bad]}\n`, stderr: '' };
      }
      if (args[0] === 'diff') return ok(DIFF);
      if (args.includes('commit')) { commits += 1; return ok(); }
      if (args[0] === 'rev-parse') return ok(`${commits === 0 ? 'a'.repeat(40) : 'f'.repeat(40)}\n`);
      return ok();
    },
    rulesTest(base) {
      calls.push(`rules-test ELANOUS_GATE_BASE_SHA=${base}`);
      if (testOut) return testOut;
      const ls = files['src/worker/x.ts']!.split('\n');
      const i = ls.findIndex((l) => l.trim() === 'const graceMs = 5000;');
      return i > 0 && !ls[i - 1]!.includes('출처:') ? { code: 1, out: numguardRed('rules contract > NUMGUARD: changed numeric bounds carry a source', 'numeric-bound: const graceMs = 5000;') } : { code: 0, out: ' 42 pass\n 0 fail\n' };
    },
    read: (f) => files[f] ?? null,
    write: (f, t) => { files[f] = t; },
  };
  return { ops, calls, files, commits: () => commits };
}

test('R0 the repo policy literals', () => {
  // 출처: #42761 — graphs/policies/worker-fleet.yaml drivers.child-harness.rules_gate literals
  expect(POLICY).toEqual({ remote: 'origin', mainRef: 'main', testArgv: ['bun', 'test', 'test/rules-contract.test.ts'], timeoutMin: 15, autofixRounds: 1 });
});

test('R1 green head → nothing fixed · nothing pushed', () => {
  const c = checkout(BEFORE.replace('  const a = 1;   ', '  const a = 1;').replace('  const graceMs', '  // 출처: #42800 — fixture\n  const graceMs'));
  expect(capsuleRulesGate({ pr: 42800, branch: 'capsule/c1', policy: POLICY, ops: c.ops })).toEqual({ state: 'green', line: 'rules-gate green (#42800)' });
  expect(c.calls).toEqual(['fetch -q origin main', 'merge-base origin/main HEAD', 'diff --check base0 HEAD', 'rules-test ELANOUS_GATE_BASE_SHA=base0']);
});

test('R2 whitespace ⊕ NUMGUARD red → fixed on exactly those lines → rerun green → plain push to the PR branch', () => {
  const c = checkout(BEFORE);
  const r = capsuleRulesGate({ pr: 42800, branch: 'capsule/c1', policy: POLICY, ops: c.ops });
  expect(r).toEqual({ state: 'fixed', head: 'f'.repeat(40), line: `rules-gate green after autofix (#42800 · whitespace 1 · numguard 1) · pushed ${'f'.repeat(12)} to capsule/c1` });
  expect(c.files['src/worker/x.ts']).toBe([
    'export const f = () => {',
    '  // 출처: #42800 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)',
    '  const graceMs = 5000;',
    '  const a = 1;',
    '  return a + graceMs;',
    '};',
    '',
  ].join('\n'));
  expect(c.commits()).toBe(1);
  expect(c.calls).toEqual([
    'fetch -q origin main', 'merge-base origin/main HEAD', 'diff --check base0 HEAD', 'rules-test ELANOUS_GATE_BASE_SHA=base0',
    'diff -U0 --no-color --no-ext-diff base0 HEAD', 'add -- src/worker/x.ts', '-c -c commit -q --no-verify -m …',
    'diff --check base0 HEAD', 'rules-test ELANOUS_GATE_BASE_SHA=base0', 'rev-parse HEAD', 'push -q origin HEAD:refs/heads/capsule/c1',
  ]);
  expect(c.calls.some((x) => x.includes('--force') || x.includes('+HEAD'))).toBe(false);
});

test('R3 a red the fixers do not know → nothing written · nothing pushed · named «not mechanical»', () => {
  const c = checkout(BEFORE.replace('  const a = 1;   ', '  const a = 1;'), { code: 1, out: numguardRed('rules contract > R-DEL12 new design docs live under docs/conductor', 'docs/DESIGN-x.md') });
  const r = capsuleRulesGate({ pr: 42800, branch: 'capsule/c1', policy: POLICY, ops: c.ops });
  expect(r).toEqual({ state: 'red', line: 'rules-gate red (#42800): rules-and-ratchets (rules contract > R-DEL12 new design docs live under docs/conductor) — not mechanical: rules-and-ratchets: rules contract > R-DEL12 new design docs live under docs/conductor' });
  expect(c.commits()).toBe(0);
  expect(c.calls.some((x) => x.startsWith('push'))).toBe(false);
});

test('R4 a rules test that never ran → unmeasured (never blocks)', () => {
  const c = checkout(BEFORE.replace('  const a = 1;   ', '  const a = 1;'), { code: 1, out: 'error: Cannot find module "yaml" from "test/rules-contract.test.ts"\n' });
  expect(capsuleRulesGate({ pr: 42800, branch: 'capsule/c1', policy: POLICY, ops: c.ops })).toEqual({
    state: 'unmeasured', line: 'rules-gate unmeasured (#42800): rules test exit 1 without a failing test: error: Cannot find module "yaml" from "test/rules-contract.test.ts"',
  });
});

test('R5 the end carries the gate line · a done reply keeps its CHILD_RESULT line last · green changes nothing', () => {
  const done = { state: 'done' as const, turns: 2, sessionId: 'S1', reason: 'ok', reply: 'scene GREEN 12/0\nCHILD_RESULT CELL-A pr=42800\n' };
  const red = { state: 'red' as const, line: 'rules-gate red (#42800): diff-check' };
  expect(endAfterRulesGate(done, red)).toEqual({ ...done, reason: 'ok · rules-gate red (#42800): diff-check',
    reply: 'scene GREEN 12/0\nrules-gate red (#42800): diff-check\nCHILD_RESULT CELL-A pr=42800\n' });
  expect(endAfterRulesGate(done, { state: 'green', line: 'rules-gate green (#42800)' })).toEqual(done);
  const stopped = { state: 'blocked' as const, turns: 1, sessionId: null, reason: 'stopped: goal timeout: over 90 min', reply: 'r' };
  expect(endAfterRulesGate(stopped, red)).toEqual({ ...stopped, reason: 'stopped: goal timeout: over 90 min · rules-gate red (#42800): diff-check' });
});
