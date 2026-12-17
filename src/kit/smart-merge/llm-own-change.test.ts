// SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE (r1 #46943 must ②③): every read failure is «not kept» (fail closed) · a common trivial line in
// main never stands in for the PR's own trivial run elsewhere.
import { expect, test } from 'bun:test';
import type { GitRun } from '../../git-fs/smart-run.js';
import { llmOwnChangeMoved } from './smart-refresh.js';

const MAIN = 'a'.repeat(40); const HEAD = 'b'.repeat(40); const MERGED = 'c'.repeat(40); const BASE = 'd'.repeat(40);
const DIFF = 'diff --git a/src/x.ts b/src/x.ts\n--- a/src/x.ts\n+++ b/src/x.ts\n@@ -2,0 +3,2 @@\n+  if (ok) go();\n+}\n';
const HEAD_FILE = 'function f() {\n  return 1;\n  if (ok) go();\n}\n';
const fake = (files: Record<string, string | null>): GitRun => ((args: readonly string[]) => {
  const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });
  if (args[0] === 'merge-base') return ok(`${BASE}\n`);
  if (args[0] === 'diff') return ok(args.includes(MAIN) ? '' : DIFF);
  if (args[0] === 'show') {
    const sha = args[1]!.split(':')[0]!;
    // main's file defaults to the merge-base file (main did not touch it) · null = unreadable
    const body = sha === MAIN && !(MAIN in files) ? BASE_FILE : files[sha];
    return body === null || body === undefined ? { status: 128, stdout: '', stderr: 'fatal: bad object' } : ok(body);
  }
  return { status: 1, stdout: '', stderr: 'unexpected' };
}) as unknown as GitRun;
const BASE_FILE = 'function f() {\n  return 1;\n';

test('a git show failure at head or merged is not kept (no push)', () => {
  expect(llmOwnChangeMoved(fake({ [HEAD]: null, [MERGED]: HEAD_FILE }), MAIN, HEAD, MERGED)).toContain('unreadable');
  expect(llmOwnChangeMoved(fake({ [HEAD]: HEAD_FILE, [MERGED]: null }), MAIN, HEAD, MERGED)).toContain('unreadable');
  // r1fd: a run held by one context line reads main's file too (is the «context + PR lines» there already?) — unreadable → no push
  expect(llmOwnChangeMoved(fake({ [HEAD]: HEAD_FILE, [MERGED]: HEAD_FILE, [MAIN]: null }), MAIN, HEAD, MERGED)).toContain('unreadable on main');
});

test('kept in place → null · the PR line rewritten → card', () => {
  expect(llmOwnChangeMoved(fake({ [HEAD]: HEAD_FILE, [MERGED]: HEAD_FILE }), MAIN, HEAD, MERGED)).toBeNull();
  expect(llmOwnChangeMoved(fake({ [HEAD]: HEAD_FILE, [MERGED]: 'function f() {\n  return 1;\n  if (ok) stop();\n}\n' }), MAIN, HEAD, MERGED)).toContain('src/x.ts:3');
});

test('re-indented (moved) PR line is not kept — indentation is verbatim', () => {
  expect(llmOwnChangeMoved(fake({ [HEAD]: HEAD_FILE, [MERGED]: 'function f() {\n  return 1;\n}\nif (ok) go();\n}\n' }), MAIN, HEAD, MERGED)).toContain('src/x.ts:3');
});

test('the same lines moved under another parent at the same indent are not kept (#46890 shape)', () => {
  const merged = 'function g() {\n  return 2;\n  if (ok) go();\n}\nfunction f() {\n  return 1;\n}\n';
  expect(llmOwnChangeMoved(fake({ [HEAD]: HEAD_FILE, [MERGED]: merged }), MAIN, HEAD, MERGED)).toContain('src/x.ts:3');
});

// r1bd #46943 ③ · late should: one merged block never serves two equal PR runs · a non-greedy match still finds A,B,x,x,x,B,C.
const fakeDiff = (diff: string, files: Record<string, string>, mainDiff = ''): GitRun => ((args: readonly string[]) => {
  const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });
  if (args[0] === 'merge-base') return ok(`${BASE}\n`);
  if (args[0] === 'diff') return ok(args.includes(MAIN) ? mainDiff : diff);
  if (args[0] === 'show') {
    const sha = args[1]!.split(':')[0]!;
    // main's file defaults to empty (none of the «context + PR lines» there) unless the test gives one
    const body = sha === MAIN && !(MAIN in files) ? '' : files[sha];
    return body === undefined ? { status: 128, stdout: '', stderr: 'bad' } : ok(body);
  }
  return { status: 1, stdout: '', stderr: 'unexpected' };
}) as unknown as GitRun;

test('the PR adds the same block twice · the LLM keeps one → card', () => {
  const head = 'a();\nlog(1);\nb();\nlog(1);\n';
  const diff = 'diff --git a/src/y.ts b/src/y.ts\n--- a/src/y.ts\n+++ b/src/y.ts\n@@ -1,0 +2 @@\n+log(1);\n@@ -2,0 +4 @@\n+log(1);\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: 'a();\nlog(1);\nb();\n' }), MAIN, HEAD, MERGED)).toContain('src/y.ts:4');
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: head }), MAIN, HEAD, MERGED)).toBeNull();
});

test('backtracking: A,B,x,x,B,x,x,x,C keeps the run A,B,C (the first B leaves C past the gap · the second does not)', () => {
  const diff = 'diff --git a/src/z.ts b/src/z.ts\n--- a/src/z.ts\n+++ b/src/z.ts\n@@ -0,0 +1,3 @@\n+A();\n+B();\n+C();\n';
  const merged = 'A();\nB();\nx();\nx();\nB();\nx();\nx();\nx();\nC();\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: 'A();\nB();\nC();\n', [MERGED]: merged }), MAIN, HEAD, MERGED)).toBeNull();
});

// r1cd #46943 ③ · late should (a)(b)
test('the same top-level line elsewhere in main does not stand in for the PR line the LLM dropped', () => {
  const head = 'import a;\nsetup();\nregister(x);\nrun();\n// tail\nregister(x);\n';
  const diff = 'diff --git a/src/m.ts b/src/m.ts\n--- a/src/m.ts\n+++ b/src/m.ts\n@@ -2,0 +3 @@\n+register(x);\n';
  // main already had `register(x);` near the tail · the LLM dropped the PR's one between setup() and run()
  const merged = 'import a;\nsetup();\nrun();\n// tail\nregister(x);\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: merged }), MAIN, HEAD, MERGED)).toContain('src/m.ts:3');
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: head }), MAIN, HEAD, MERGED)).toBeNull();
});

test('an added line that starts with "++" is a body line, not a file header', () => {
  const head = 'let counter = 0;\n++ counter;\nend();\n';
  const diff = 'diff --git a/src/c.ts b/src/c.ts\n--- a/src/c.ts\n+++ b/src/c.ts\n@@ -1,0 +2 @@\n+++ counter;\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: 'let counter = 0;\nend();\n' }), MAIN, HEAD, MERGED)).toContain('src/c.ts:2');
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: head }), MAIN, HEAD, MERGED)).toBeNull();
});

test('a long run of identical lines with its last line missing ends in a card fast (failure memo)', () => {
  const run = Array.from({ length: 40 }, () => '}');
  const head = ['start();', ...run, 'done();', 'stop();'].join('\n') + '\n';
  const diff = `diff --git a/src/b.ts b/src/b.ts\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1,0 +2,41 @@\n${[...run, 'done();'].map((l) => `+${l}`).join('\n')}\n`;
  const merged = ['start();', ...Array.from({ length: 80 }, () => '}'), 'stop();'].join('\n') + '\n';
  const t0 = performance.now();
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: merged }), MAIN, HEAD, MERGED)).toContain('src/b.ts:2');
  // 출처: #46943 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  expect(performance.now() - t0).toBeLessThan(100);
});

// r1dd #46943 ③ (reviewer example verbatim): both context anchors must hold unless main itself edited one of them.
test('setup/register/run/tail/register/run: the dropped first register(x) is not covered by the later register(x); run()', () => {
  const head = 'setup();\nregister(x);\nrun();\ntail();\nregister(x);\nrun();\n';
  const diff = 'diff --git a/src/r.ts b/src/r.ts\n--- a/src/r.ts\n+++ b/src/r.ts\n@@ -1,0 +2 @@\n+register(x);\n';
  const merged = 'setup();\nrun();\ntail();\nregister(x);\nrun();\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: merged }), MAIN, HEAD, MERGED)).toContain('src/r.ts:2');
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: head }), MAIN, HEAD, MERGED)).toBeNull();
  // main edited the line after the PR's (base line 2 `run();` → `go();`): the before anchor alone holds the run
  const mainDiff = 'diff --git a/src/r.ts b/src/r.ts\n--- a/src/r.ts\n+++ b/src/r.ts\n@@ -2 +2 @@\n-run();\n+go();\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: 'setup();\nregister(x);\ngo();\ntail();\nregister(x);\nrun();\n' }, mainDiff), MAIN, HEAD, MERGED)).toBeNull();
});

test('r1ed: when every context line of the run is main\'s edit the position is unprovable → card (stop when unsure)', () => {
  const head = 'setup();\nregister(x);\nrun();\ntail();\nregister(x);\nrun();\n';
  const diff = 'diff --git a/src/r.ts b/src/r.ts\n--- a/src/r.ts\n+++ b/src/r.ts\n@@ -1,0 +2 @@\n+register(x);\n';
  const mainDiff = 'diff --git a/src/r.ts b/src/r.ts\n--- a/src/r.ts\n+++ b/src/r.ts\n@@ -1,2 +1,2 @@\n-setup();\n-run();\n+setup2();\n+run2();\n';
  const merged = 'setup2();\nrun2();\ntail();\nregister(x);\nrun();\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: merged }, mainDiff), MAIN, HEAD, MERGED)).toContain('position unprovable');
  // even a merged result that does keep the line is not pushed — nothing proves where it belongs
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: 'setup2();\nregister(x);\nrun2();\ntail();\nregister(x);\nrun();\n' }, mainDiff), MAIN, HEAD, MERGED)).toContain('position unprovable');
});

// r1fd #46943 (SMART-MERGE-ANCHOR-POSITION): a run held by ONE context line (main edited the other) — the same «context + PR line»
// elsewhere must not hide the PR line the LLM dropped. main's file and the merged file both carry a second setup();register(x);.
test('r1fd: the same «context + PR line» also in main\'s file → card, whether the LLM dropped the PR line or kept it', () => {
  // merge-base: setup();run();tail();setup();register(x);end(); · PR adds register(x) after the FIRST setup() · main: run() → go()
  const head = 'setup();\nregister(x);\nrun();\ntail();\nsetup();\nregister(x);\nend();\n';
  const diff = 'diff --git a/src/r.ts b/src/r.ts\n--- a/src/r.ts\n+++ b/src/r.ts\n@@ -1,0 +2 @@\n+register(x);\n';
  const mainDiff = 'diff --git a/src/r.ts b/src/r.ts\n--- a/src/r.ts\n+++ b/src/r.ts\n@@ -2 +2 @@\n-run();\n+go();\n';
  const mainFile = 'setup();\ngo();\ntail();\nsetup();\nregister(x);\nend();\n';
  // dropped: the only setup();register(x); left is main's own (line 4) — before r1fd it stood in for the PR's → pushed
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: mainFile, [MAIN]: mainFile }, mainDiff), MAIN, HEAD, MERGED)).toContain('position unprovable');
  const kept = 'setup();\nregister(x);\ngo();\ntail();\nsetup();\nregister(x);\nend();\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: kept, [MAIN]: mainFile }, mainDiff), MAIN, HEAD, MERGED)).toContain('src/r.ts:2');
});

test('r1fd: «context + PR line» placed twice in the merged file near its place → card · once → kept (no push only when unsure)', () => {
  const head = 'setup();\nregister(x);\nrun();\ntail();\n';
  const diff = 'diff --git a/src/r.ts b/src/r.ts\n--- a/src/r.ts\n+++ b/src/r.ts\n@@ -1,0 +2 @@\n+register(x);\n';
  const mainDiff = 'diff --git a/src/r.ts b/src/r.ts\n--- a/src/r.ts\n+++ b/src/r.ts\n@@ -2 +2 @@\n-run();\n+go();\n';
  const mainFile = 'setup();\ngo();\ntail();\n';
  // the LLM wrote the pair twice (once in place of go()) — which one is the PR's is unprovable
  const twice = 'setup();\nregister(x);\nsetup();\nregister(x);\ntail();\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: twice, [MAIN]: mainFile }, mainDiff), MAIN, HEAD, MERGED)).toContain('position unprovable');
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: 'setup();\nregister(x);\ngo();\ntail();\n', [MAIN]: mainFile }, mainDiff), MAIN, HEAD, MERGED)).toBeNull();
});

test('r1fd: the anchor is searched only near where its head line lands — a far copy of the pair does not stand in', () => {
  // head line 30 (setup) · main added nothing above it → expected merged line 30 · window ± (gap 3 + main's 2 changed lines)
  const filler = Array.from({ length: 30 }, (_, i) => `f${i}();`);
  const head = [...filler, 'setup();', 'register(x);', 'run();', 'tail();'].join('\n') + '\n';
  const diff = 'diff --git a/src/r.ts b/src/r.ts\n--- a/src/r.ts\n+++ b/src/r.ts\n@@ -31,0 +32 @@\n+register(x);\n';
  const mainDiff = 'diff --git a/src/r.ts b/src/r.ts\n--- a/src/r.ts\n+++ b/src/r.ts\n@@ -32 +32 @@\n-run();\n+go();\n';
  // the LLM dropped the PR line in place and wrote the pair at the top (line 0) — out of the window → lost
  const far = ['setup();', 'register(x);', ...filler, 'setup();', 'go();', 'tail();'].join('\n') + '\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: far }, mainDiff), MAIN, HEAD, MERGED)).toContain('src/r.ts:32');
  const inPlace = [...filler, 'setup();', 'register(x);', 'go();', 'tail();'].join('\n') + '\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: inPlace }, mainDiff), MAIN, HEAD, MERGED)).toBeNull();
});

// r1gd #46943: main's copy with a line between the PR lines (within OWN_RUN_GAP) is the same match the merged search accepts —
// the duplicate count uses the same matcher, so it is ambiguous too (no push)
test('r1gd: main has «setup(); A(); X(); B();» · the PR run is [setup() anchor, A(), B()] → card, dropped or kept', () => {
  // merge-base: setup();run();tail();setup();A();X();B();end(); · PR adds A();B(); after the FIRST setup() · main: run() → go()
  const head = 'setup();\nA();\nB();\nrun();\ntail();\nsetup();\nA();\nX();\nB();\nend();\n';
  const diff = 'diff --git a/src/g.ts b/src/g.ts\n--- a/src/g.ts\n+++ b/src/g.ts\n@@ -1,0 +2,2 @@\n+A();\n+B();\n';
  const mainDiff = 'diff --git a/src/g.ts b/src/g.ts\n--- a/src/g.ts\n+++ b/src/g.ts\n@@ -2 +2 @@\n-run();\n+go();\n';
  const mainFile = 'setup();\ngo();\ntail();\nsetup();\nA();\nX();\nB();\nend();\n';
  // dropped: main's gapped copy (lines 3..6) sits inside the window — before r1gd it stood in for the PR's A();B(); → pushed
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: mainFile, [MAIN]: mainFile }, mainDiff), MAIN, HEAD, MERGED)).toContain('position unprovable');
  const kept = 'setup();\nA();\nB();\ngo();\ntail();\nsetup();\nA();\nX();\nB();\nend();\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: kept, [MAIN]: mainFile }, mainDiff), MAIN, HEAD, MERGED)).toContain('position unprovable');
  // no copy in main → the same kept result is pushed (null)
  const head1 = 'setup();\nA();\nB();\nrun();\ntail();\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head1, [MERGED]: 'setup();\nA();\nB();\ngo();\ntail();\n', [MAIN]: 'setup();\ngo();\ntail();\n' }, mainDiff), MAIN, HEAD, MERGED)).toBeNull();
});

// r1id #46943: the two-anchor sequence too — main's own «setup(); register(x); run();» near the PR's place stands in for the dropped one
test('r1id: main has the same before + PR line + after near its place → card, dropped or kept · no copy → kept', () => {
  // merge-base: setup();run();setup();register(x);run(); · PR adds register(x) between the FIRST setup() and run() · main: unrelated tail edit
  const head = 'setup();\nregister(x);\nrun();\nsetup();\nregister(x);\nrun();\nend();\n';
  const diff = 'diff --git a/src/t.ts b/src/t.ts\n--- a/src/t.ts\n+++ b/src/t.ts\n@@ -1,0 +2 @@\n+register(x);\n';
  const mainDiff = 'diff --git a/src/t.ts b/src/t.ts\n--- a/src/t.ts\n+++ b/src/t.ts\n@@ -6 +6 @@\n-end();\n+fin();\n';
  const mainFile = 'setup();\nrun();\nsetup();\nregister(x);\nrun();\nfin();\n';
  // dropped: main's copy (lines 2..4) sits inside the window — before r1id it matched as the PR's run → pushed
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: mainFile, [MAIN]: mainFile }, mainDiff), MAIN, HEAD, MERGED)).toContain('position unprovable');
  const kept = 'setup();\nregister(x);\nrun();\nsetup();\nregister(x);\nrun();\nfin();\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: kept, [MAIN]: mainFile }, mainDiff), MAIN, HEAD, MERGED)).toContain('position unprovable');
  const head1 = 'setup();\nregister(x);\nrun();\nend();\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head1, [MERGED]: 'setup();\nregister(x);\nrun();\nfin();\n', [MAIN]: 'setup();\nrun();\nfin();\n' }, mainDiff), MAIN, HEAD, MERGED)).toBeNull();
});

test('a second merged combination outside the mapped window is ambiguous, even with both anchors', () => {
  const filler = Array.from({ length: 30 }, (_, i) => `f${i}();`).join('\n') + '\n';
  const head = `${filler}setup();\nregister(x);\nrun();\ntail();\n`;
  const diff = 'diff --git a/src/r.ts b/src/r.ts\n--- a/src/r.ts\n+++ b/src/r.ts\n@@ -31,0 +32 @@\n+register(x);\n';
  const main = `${filler}setup();\nrun();\ntail();\n`;
  const merged = `setup();\nregister(x);\nrun();\n${head}`;
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MERGED]: merged, [MAIN]: main }), MAIN, HEAD, MERGED)).toContain('position unprovable');
});

test('one before anchor with two completions from the same start is ambiguous', () => {
  const diff = 'diff --git a/src/t.ts b/src/t.ts\n--- a/src/t.ts\n+++ b/src/t.ts\n@@ -1,0 +2,2 @@\n+register(x);\n+finish();\n';
  const mainDiff = 'diff --git a/src/t.ts b/src/t.ts\n--- a/src/t.ts\n+++ b/src/t.ts\n@@ -2 +2 @@\n-run();\n+go();\n';
  const head = 'setup();\nregister(x);\nfinish();\nrun();\ntail();\n';
  const main = 'setup();\ngo();\ntail();\n';
  const duplicate = 'setup();\nregister(x);\nfinish();\nfinish();\ngo();\ntail();\n';
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MAIN]: main, [MERGED]: duplicate }, mainDiff), MAIN, HEAD, MERGED)).toContain('position unprovable');
  expect(llmOwnChangeMoved(fakeDiff(diff, { [HEAD]: head, [MAIN]: main, [MERGED]: 'setup();\nregister(x);\nfinish();\ngo();\ntail();\n' }, mainDiff), MAIN, HEAD, MERGED)).toBeNull();
});
