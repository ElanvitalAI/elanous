import { simWorldScenarios } from '../ux-sim/sim-world/land/STALE-BASE-REVERT-SPLIT-AWARE.js';
import { simWorldScenarios as failOpenScenarios } from '../ux-sim/sim-world/land/STALE-BASE-REVERT-SPLIT-FAILOPEN.js';
import { simWorldScenarios as falsePositiveScenarios } from '../ux-sim/sim-world/land/STALE-BASE-REVERT-SPLIT-FALSE-POSITIVE.js';
import { createSimWorldRecorder } from '../ux-sim/sim-world/recorder.js';

import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectStaleBaseRevert, deletedRanges, diffTargetPath, foldTargetOk, moveKey, movedRatioOf, parseDeclaredRemovals } from './stale-base-revert.js';

function repo(): { dir: string; run: (...a: string[]) => string; write: (f: string, body: string) => void; commit: (msg: string) => string } {
  const dir = mkdtempSync(join(tmpdir(), 'stale-revert-'));
  const run = (...a: string[]): string => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } }).trim();
  run('init', '-q', '-b', 'main');
  return {
    dir, run,
    write: (f, body) => writeFileSync(join(dir, f), body),
    commit: (msg) => { run('add', '-A'); run('commit', '-q', '-m', msg); return run('rev-parse', 'HEAD'); },
  };
}

const twelve = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima'];

test('deletedRanges reads -U0 hunk headers (count 0 = pure insert)', () => {
  expect(deletedRanges('@@ -3,2 +3,0 @@\n@@ -9 +7 @@\n@@ -12,0 +11,4 @@\n')).toEqual([[3, 2], [9, 1]]);
});

test('stale copy of a file (branch merged main, then committed the old file) is refused with the wiped PR named', () => {
  const r = repo();
  try {
    r.write('a.ts', 'base\n'); r.write('side.ts', 'one\n'); r.commit('base');
    r.run('checkout', '-q', '-b', 'feature');
    r.run('checkout', '-q', 'main');
    r.write('a.ts', `base\n${twelve.join('\n')}\n`); r.commit('feat: other work (#9001)');
    r.run('checkout', '-q', 'feature');
    r.run('merge', '-q', '--no-edit', 'main');
    r.write('a.ts', 'base\n'); r.write('side.ts', 'one\ntwo\n'); r.commit('fix: my side change (#9002)');
    expect(detectStaleBaseRevert(r.dir, 'main', 'feature').ok).toBe(false); // up to date with main still refused
    r.run('checkout', '-q', 'main'); r.write('c.ts', 'later\n'); r.commit('chore: later (#9004)');
    const out = detectStaleBaseRevert(r.dir, 'main', 'feature');
    expect(out.ok).toBe(false);
    expect(out.hits.map((h) => [h.file, h.lines, h.subject])).toEqual([['a.ts', 12, 'feat: other work (#9001)']]);
    expect(out.card).toContain('rebase/merge main first');
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('own rewrite is refused with a filled declaration candidate, not automatically declared', () => {
  const r = repo();
  try {
    r.write('a.ts', 'base\n'); r.commit('base');
    r.write('a.ts', `base\n${twelve.join('\n')}\n`); r.commit('feat: prior (#9001)');
    r.run('checkout', '-q', '-b', 'feature');
    r.write('a.ts', 'base\nreplacement\n'); r.commit('refactor: rewrite');
    const result = detectStaleBaseRevert(r.dir, 'main', 'feature');
    expect(result.ok).toBe(false);
    expect(result.card).toContain('의도된 삭제: a.ts (PR 수정으로 기존 줄 대체; 의도 확인 후 사용)');
    expect(result.hits.map((hit) => hit.file)).toEqual(['a.ts']);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('a real edit that keeps part of a recent PR passes · up-to-date head passes', () => {
  const r = repo();
  try {
    r.write('a.ts', 'base\n'); r.commit('base');
    r.write('a.ts', `base\n${twelve.join('\n')}\n`); r.commit('feat: other work (#9001)');
    r.run('checkout', '-q', '-b', 'feature');
    r.write('a.ts', `base\n${twelve.slice(0, 6).join('\n')}\nmine\n`); r.commit('refactor: trim (#9003)');
    expect(detectStaleBaseRevert(r.dir, 'main', 'feature').ok).toBe(true); // head contains main
    r.run('checkout', '-q', 'main');
    r.write('b.ts', 'later\n'); r.commit('chore: later (#9004)');
    const out = detectStaleBaseRevert(r.dir, 'main', 'feature');
    expect(out.ok).toBe(true);
    expect(out.hits).toEqual([]);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('wiped lines older than the window are not counted', () => {
  const r = repo();
  try {
    r.write('a.ts', 'base\n'); r.commit('base');
    r.write('a.ts', `base\n${twelve.join('\n')}\n`); r.commit('feat: other work (#9001)');
    r.run('checkout', '-q', '-b', 'feature');
    r.write('a.ts', 'base\n'); r.commit('chore: drop (#9005)');
    r.run('checkout', '-q', 'main');
    r.write('b.ts', 'later\n'); r.commit('chore: later (#9004)');
    const future = Math.floor(Date.now() / 1000) + 49 * 3600;
    expect(detectStaleBaseRevert(r.dir, 'main', 'feature', { nowSec: future }).ok).toBe(true);
    expect(detectStaleBaseRevert(r.dir, 'main', 'feature').ok).toBe(false);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

// REVERT-GUARD-DECLARED-SUPERSEDE (11-27 · #40471 removes route-policy.default.json that #40401 added, on purpose).
test('PR-body «의도된 삭제» lines: path / #PR with a reason · no reason = no declaration', () => {
  expect(parseDeclaredRemovals('intro\n의도된 삭제: src/router/route-policy.default.json (kit 통합으로 대체)\n- 의도된 삭제: #40401, `src/x.ts` (superseded)\nIntended removal: #7 (old)\n의도된 삭제: src/y.ts'))
    .toEqual({ paths: ['src/router/route-policy.default.json', 'src/x.ts'], prs: [40401, 7] });
});

test('a declared path or PR is excluded from the wipe check · an undeclared wipe still refuses · the card suggests the line', () => {
  const r = repo();
  try {
    r.write('a.ts', 'base\n'); r.write('b.ts', 'base\n'); r.commit('base');
    r.run('checkout', '-q', '-b', 'feature'); r.run('checkout', '-q', 'main');
    r.write('a.ts', `base\n${twelve.join('\n')}\n`); r.commit('feat: policy file (#40401)');
    r.write('b.ts', `base\n${twelve.map((x) => `${x}-2`).join('\n')}\n`); r.commit('feat: other (#40402)');
    r.run('checkout', '-q', 'feature'); r.run('merge', '-q', '--no-edit', 'main');
    r.write('a.ts', 'base\n'); r.write('b.ts', 'base\n'); r.commit('refactor: kit supersedes (#40471)');
    const none = detectStaleBaseRevert(r.dir, 'main', 'feature');
    expect(none.hits.map((h) => h.file).sort()).toEqual(['a.ts', 'b.ts']);
    expect(none.card).toContain('의도된 삭제: ');
    const byPath = detectStaleBaseRevert(r.dir, 'main', 'feature', { declared: { paths: ['a.ts'], prs: [] } });
    expect([byPath.ok, byPath.hits.map((h) => h.file)]).toEqual([false, ['b.ts']]);
    for (const body of [
      '의도된 삭제: a.ts (superseded)',
      '의도된 삭제: `a.ts` (superseded)',
      '의도된 삭제: **a.ts** (superseded)',
      '- 의도된 삭제: a.ts (superseded)',
      '의도된 삭제: - `a.ts` (superseded)',
    ]) {
      const declared = parseDeclaredRemovals(body);
      expect(declared).toEqual({ paths: ['a.ts'], prs: [] });
      const result = detectStaleBaseRevert(r.dir, 'main', 'feature', { declared });
      expect(result.ok).toBe(false);
      expect(result.hits.map((h) => h.file)).toEqual(['b.ts']);
      expect(result.card).toContain('REFUSE stale-base-revert:');
      const allowed = detectStaleBaseRevert(r.dir, 'main', 'feature', {
        declared: { paths: [...declared.paths, 'b.ts'], prs: declared.prs },
      });
      expect(allowed.ok).toBe(true);
      expect(allowed.hits).toEqual([]);
    }
    const both = detectStaleBaseRevert(r.dir, 'main', 'feature', { declared: { paths: ['a.ts'], prs: [40402] } });
    expect(both.ok).toBe(true);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('a file the PR\'s own commit deleted is intended (no body line) · the same lines missing without a deletion still refuse', () => {
  const r = repo();
  try {
    r.write('a.ts', 'base\n'); r.commit('base');
    r.run('checkout', '-q', '-b', 'feature'); r.run('checkout', '-q', 'main');
    r.write('t.test.ts', `${twelve.join('\n')}\n`); r.commit('test: added today (#40373)');
    r.run('checkout', '-q', 'feature'); r.run('merge', '-q', '--no-edit', 'main');
    r.run('rm', '-q', 't.test.ts'); r.commit('chore: drop the superseded test (#40444)');
    expect(detectStaleBaseRevert(r.dir, 'main', 'feature').ok).toBe(true);
    r.run('checkout', '-q', '-b', 'stale', 'feature~1');
    r.write('t.test.ts', 'other\n'); r.commit('stale copy');
    expect(detectStaleBaseRevert(r.dir, 'main', 'stale').ok).toBe(false);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

for (const seed of [1, 2, 3]) {
  test(`land/STALE-BASE-REVERT-SPLIT-AWARE seed ${seed}`, async () => {
    const scenario = simWorldScenarios[0]!;
    const root = mkdtempSync(join(tmpdir(), 'split-world-'));
    try {
      const args = { world: 'land', scenario: scenario.id, seed, engine: 'legacy' as const };
      const result = await scenario.run({
        ...args, scenarioId: scenario.id, universeRoot: root,
        recorder: createSimWorldRecorder({ ...args, dir: join(root, 'rec') }),
        random: () => 0.5, device: () => { throw new Error('no devices'); },
        readProduct: () => { throw new Error('unexpected product read'); },
      });
      expect(result).toEqual({ ok: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('a text split keeps a Git-detected rename in the union and refuses one missing line', () => {
  const r = repo();
  try {
    r.write('source.txt', twelve.join('\n') + '\n');
    const owner = r.commit('main content');
    r.run('switch', '-qc', 'split');
    r.run('rm', '-q', 'source.txt');
    r.write('first.txt', twelve.slice(0, -3).join('\n') + '\n');
    r.write('last.txt', twelve.slice(-3).join('\n') + '\n');
    const good = detectStaleBaseRevert(r.dir, 'main', r.commit('split'));
    expect(good.moved?.map(h => h.commit)).toEqual([owner]);
    expect(good.ok).toBe(true);
    r.write('last.txt', twelve.slice(-3, -1).join('\n') + '\n');
    const bad = detectStaleBaseRevert(r.dir, 'main', r.commit('lost line'));
    expect(bad.hits.map(h => [h.commit, h.missing])).toEqual([[owner, ['lima']]]);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('a verbatim move into a module function (this.x → this[\'x\'] · one indent less) is a move · a stale copy still refuses', () => {
  const r = repo();
  try {
    const method = (self: (n: string) => string, indent: string) => twelve.map((w) => `${indent}const ${w} = ${self(w)}.get('${w}');`).join('\n');
    r.write('pane.ts', 'class Pane {\n}\n'); r.write('mod.ts', '// mod\n'); r.commit('base');
    r.run('checkout', '-q', '-b', 'split');
    r.run('checkout', '-q', 'main');
    r.write('pane.ts', `class Pane {\n  load() {\n${method((w) => `this.${w}`, '    ')}\n  }\n}\n`); r.commit('feat: recent load body (#9101)');
    r.run('checkout', '-q', 'split');
    r.run('merge', '-q', '--no-edit', 'main');
    // The split: the body leaves the class and lands in a module function that reads private members by brackets.
    r.write('pane.ts', 'class Pane {\n  load() { return load.call(this); }\n}\n');
    r.write('mod.ts', `// mod\nexport function load(this: Pane) {\n${method((w) => `this['${w}']`, '  ')}\n}\n`);
    r.commit('refactor: move load into mod (#9102)');
    const moved = detectStaleBaseRevert(r.dir, 'main', 'split', { movedRatio: 0.8 });
    expect(moved.ok).toBe(true);
    expect(moved.moved?.map((h) => h.file)).toEqual(['pane.ts']);

    // Same removal without re-adding the body anywhere (a stale copy) — still refused, brackets or not.
    r.run('checkout', '-q', '-b', 'stale', 'main~0');
    r.write('pane.ts', 'class Pane {\n}\n'); r.write('mod.ts', `// mod\nexport const note = "this['alpha']";\n`); r.commit('fix: stale copy (#9103)');
    const stale = detectStaleBaseRevert(r.dir, 'main', 'stale', { movedRatio: 0.8 });
    expect(stale.ok).toBe(false);
    expect(stale.hits.map((h) => h.file)).toEqual(['pane.ts']);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('moveKey folds only bracket access on this with a plain identifier', () => {
  expect(moveKey("    this['policy'].pane.x")).toBe('this.policy.pane.x');
  expect(moveKey('  this["log"](1)')).toBe('this.log(1)');
  expect(moveKey("other['policy']")).toBe("other['policy']");
  expect(moveKey("this['a-b']")).toBe("this['a-b']");
  expect(moveKey("this[key]")).toBe('this[key]');
});

// MOVE-FOLD-OTHER-FILE (OP 12-17 · #47461 FU): «정규화로 맞은 줄은 hit 파일이 아닌 다른 파일에 더해졌을 때만 이동 인정 · 같은
// 파일은 trim 정확 일치만». A branch that rewrites main's lines back to the other spelling in the SAME file is a stale revert
// wherever the text sits — string, comment, multi-line template, regex literal, block comment body, or plain code.
const sameFileReverts: ReadonlyArray<readonly [string, (w: string) => string, (w: string) => string, string?, string?]> = [
  ['string: main this.x · branch this[\'x\']', (w) => `const ${w} = "this.${w}";`, (w) => `const ${w} = "this['${w}']";`],
  ['string: main this[\'x\'] · branch this.x', (w) => `const ${w} = "this['${w}']";`, (w) => `const ${w} = "this.${w}";`],
  ['line comment', (w) => `0; // this.${w}`, (w) => `0; // this['${w}']`],
  ['multi-line template body', (w) => `  ${w}: this.${w}`, (w) => `  ${w}: this['${w}']`, 'const t = `\n', '\n`;'],
  ['regex literal', (w) => `const ${w} = /this.${w}/;`, (w) => `const ${w} = /this['${w}']/;`],
  ['block comment body (no leading *)', (w) => `  reads this.${w}`, (w) => `  reads this['${w}']`, '/*\n', '\n*/'],
  ['plain code in the same file', (w) => `const ${w} = this.${w};`, (w) => `const ${w} = this['${w}'];`],
];
for (const [label, mainSpelling, staleSpelling, open = '', close = ''] of sameFileReverts) {
  test(`a same-file stale revert (${label}) still refuses (real git)`, () => {
    const r = repo();
    try {
      const body = (spell: (w: string) => string) => `${open}${twelve.map(spell).join('\n')}${close}\n`;
      r.write('notes.ts', body(staleSpelling)); r.commit('base');
      r.run('checkout', '-q', '-b', 'stale');
      r.run('checkout', '-q', 'main');
      r.write('notes.ts', body(mainSpelling)); r.commit('fix: recent spelling (#9201)');
      r.run('checkout', '-q', 'stale');
      r.run('merge', '-q', '--no-edit', 'main');
      r.write('notes.ts', body(staleSpelling)); r.commit('chore: stale copy (#9202)');
      const res = detectStaleBaseRevert(r.dir, 'main', 'stale', { movedRatio: 0.8 });
      expect(res.ok).toBe(false);
      expect(res.hits.map((h) => h.file)).toEqual(['notes.ts']);
      expect(res.moved ?? []).toEqual([]);
    } finally { rmSync(r.dir, { recursive: true, force: true }); }
  });
}

test('a split that moves string-carrying lines into ANOTHER file (this.x → this[\'x\']) is a move · an exact same-file move still counts', () => {
  const r = repo();
  try {
    const line = (self: (w: string) => string) => (w: string) => `const ${w} = ${self(w)}.get("${w}") ?? '/${w}/*';`;
    r.write('pane.ts', 'class Pane {\n}\n'); r.write('tabs.ts', '// tabs\n'); r.commit('base');
    r.run('checkout', '-q', '-b', 'split');
    r.run('checkout', '-q', 'main');
    r.write('pane.ts', `class Pane {\n  load() {\n${twelve.map(line((w) => `this.${w}`)).map((x) => `    ${x}`).join('\n')}\n  }\n}\n`); r.commit('feat: recent load body (#9301)');
    r.run('checkout', '-q', 'split');
    r.run('merge', '-q', '--no-edit', 'main');
    r.write('pane.ts', 'class Pane {\n  load() { return load.call(this); }\n}\n');
    r.write('tabs.ts', `// tabs\nexport function load(this: Pane) {\n${twelve.map(line((w) => `this['${w}']`)).map((x) => `  ${x}`).join('\n')}\n}\n`);
    r.commit('refactor: move load into tabs (#9302)');
    const moved = detectStaleBaseRevert(r.dir, 'main', 'split', { movedRatio: 0.8 });
    expect(moved.ok).toBe(true);
    expect(moved.moved?.map((h) => h.file)).toEqual(['pane.ts']);

    // The same body re-indented inside the same file, spelling unchanged: exact (trimmed) lines → still a move.
    r.run('checkout', '-q', '-b', 'reindent', 'main');
    r.write('pane.ts', `class Pane {\n  load() {\n    if (ready) {\n${twelve.map(line((w) => `this.${w}`)).map((x) => `      ${x}`).join('\n')}\n    }\n  }\n}\n`);
    r.commit('refactor: guard load (#9303)');
    const reindent = detectStaleBaseRevert(r.dir, 'main', 'reindent', { movedRatio: 0.8 });
    expect(reindent.ok).toBe(true);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('a missing or malformed moved_ratio counts nothing as a move (fail closed)', () => {
  for (const bad of [undefined, null, 0, -0.5, 1.5, '0.8', Number.NaN]) expect(movedRatioOf(bad)).toBe(Number.POSITIVE_INFINITY);
  expect(movedRatioOf(0.8)).toBe(0.8);
  expect(movedRatioOf(1)).toBe(1);
});

// #47482 r1 (OP 12-17: ①②③ in this PR · fail closed).
test('diffTargetPath reads plain and C-quoted targets; anything unreadable is empty', () => {
  expect(diffTargetPath('b/src/a.ts')).toBe('src/a.ts');
  expect(diffTargetPath('b/노트/메모.ts')).toBe('노트/메모.ts');
  expect(diffTargetPath('"b/we\\"ird\\tname.ts"')).toBe('we"ird\tname.ts');
  expect(diffTargetPath('"b/\\353\\205\\270\\355\\212\\270.ts"')).toBe('노트.ts');
  expect(diffTargetPath('/dev/null')).toBe('');
  expect(diffTargetPath('"b/broken\\9.ts"')).toBe('');
  expect(diffTargetPath('"b/\\377.ts"')).toBe('');
  expect(diffTargetPath('"b/unterminated.ts')).toBe('');
});

test('moveKey folds this[\'x\'] only on the receiver, not on a property named this', () => {
  expect(moveKey("obj.this['x']")).toBe("obj.this['x']");
  expect(moveKey("a$this['x']")).toBe("a$this['x']");
  expect(moveKey("(this['x'])")).toBe('(this.x)');
  expect(moveKey("f(...this['x'])")).toBe('f(...this.x)');
  expect(moveKey("[...this[\"x\"], ...y]")).toBe('[...this.x, ...y]');
  expect(moveKey(".this['x']")).toBe(".this['x']");
  expect(moveKey("1..this['x']")).toBe("1..this['x']");
  expect(moveKey("f(1..this['x'], ...this['y'])")).toBe("f(1..this['x'], ...this.y)");
});

test('a split that moves spread reads (...this.x → ...this[\'x\']) into another module is a move (real git · #47482 r1b)', () => {
  const r = repo();
  try {
    const line = (self: (w: string) => string) => (w: string) => `const ${w} = [...${self(w)}, "${w}"];`;
    r.write('pane.ts', 'class Pane {\n}\n'); r.commit('base');
    r.run('checkout', '-q', '-b', 'split');
    r.run('checkout', '-q', 'main');
    r.write('pane.ts', `class Pane {\n  load() {\n${twelve.map(line((w) => `this.${w}`)).map((x) => `    ${x}`).join('\n')}\n  }\n}\n`); r.commit('feat: recent load body (#9701)');
    r.run('checkout', '-q', 'split');
    r.run('merge', '-q', '--no-edit', 'main');
    r.write('pane.ts', 'class Pane {\n  load() { return load.call(this); }\n}\n');
    r.write('mod.ts', `export function load(this: Pane) {\n${twelve.map(line((w) => `this['${w}']`)).map((x) => `  ${x}`).join('\n')}\n}\n`);
    r.commit('refactor: move load into mod (#9702)');
    const res = detectStaleBaseRevert(r.dir, 'main', 'split', { movedRatio: 0.8 });
    expect(res.ok).toBe(true);
    expect(res.moved?.map((h) => h.file)).toEqual(['pane.ts']);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('foldTargetOk: only another, readable, real-module file', () => {
  expect(foldTargetOk('apps/desktop/src/browser-pane-tabs.ts', 'apps/desktop/src/browser-pane.ts')).toBe(true);
  expect(foldTargetOk('apps/desktop/src/browser-pane.ts', 'apps/desktop/src/browser-pane.ts')).toBe(false);
  expect(foldTargetOk('', 'apps/desktop/src/browser-pane.ts')).toBe(false);
  for (const sink of ['apps/desktop/src/browser-pane.test.ts', 'src/x/fixtures/pane.ts', 'test/fixture-data/p.ts', 'docs/sample/p.ts', 'src/ux-sim/worlds/packs/desktop/p.yaml']) {
    expect(foldTargetOk(sink, 'apps/desktop/src/browser-pane.ts')).toBe(false);
  }
});

function staleSameFile(file: string) {
  const r = repo();
  const body = (self: (w: string) => string) => `${twelve.map((w) => `const ${w} = ${self(w)};`).join('\n')}\n`;
  r.write(file, body((w) => `this['${w}']`)); r.commit('base');
  r.run('checkout', '-q', '-b', 'stale');
  r.run('checkout', '-q', 'main');
  r.write(file, body((w) => `this.${w}`)); r.commit('fix: recent spelling (#9401)');
  r.run('checkout', '-q', 'stale');
  r.run('merge', '-q', '--no-edit', 'main');
  r.write(file, body((w) => `this['${w}']`)); r.commit('chore: stale copy (#9402)');
  return r;
}
for (const file of ['노트.ts', 'we"ird.ts', 'tab\tname.ts']) {
  test(`a same-file stale revert in ${JSON.stringify(file)} still refuses (real git · quoted or non-ASCII path)`, () => {
    const r = staleSameFile(file);
    try {
      const res = detectStaleBaseRevert(r.dir, 'main', 'stale', { movedRatio: 0.8 });
      expect(res.ok).toBe(false);
      expect(res.hits.map((h) => h.file)).toEqual([file]);
      expect(res.moved ?? []).toEqual([]);
    } finally { rmSync(r.dir, { recursive: true, force: true }); }
  });
}

for (const sink of ['pane.test.ts', 'fixtures/pane-copy.ts']) {
  test(`a revert of A whose folded lines are parked in ${sink} still refuses (real git)`, () => {
    const r = repo();
    try {
      const line = (self: (w: string) => string) => (w: string) => `const ${w} = ${self(w)}.get("${w}");`;
      r.write('pane.ts', 'class Pane {\n}\n'); r.commit('base');
      r.run('checkout', '-q', '-b', 'sink');
      r.run('checkout', '-q', 'main');
      r.write('pane.ts', `class Pane {\n  load() {\n${twelve.map(line((w) => `this.${w}`)).map((x) => `    ${x}`).join('\n')}\n  }\n}\n`); r.commit('feat: recent load body (#9501)');
      r.run('checkout', '-q', 'sink');
      r.run('merge', '-q', '--no-edit', 'main');
      r.write('pane.ts', 'class Pane {\n}\n');
      mkdirSync(join(r.dir, 'fixtures'), { recursive: true });
      r.write(sink, `${twelve.map(line((w) => `this['${w}']`)).join('\n')}\n`);
      r.commit('chore: park the body in a test (#9502)');
      const res = detectStaleBaseRevert(r.dir, 'main', 'sink', { movedRatio: 0.8 });
      expect(res.ok).toBe(false);
      expect(res.hits.map((h) => h.file)).toEqual(['pane.ts']);
      expect(res.moved ?? []).toEqual([]);
    } finally { rmSync(r.dir, { recursive: true, force: true }); }
  });
}

test('a split into a non-ASCII module file is still a move (the raw path is read, not dropped)', () => {
  const r = repo();
  try {
    const line = (self: (w: string) => string) => (w: string) => `const ${w} = ${self(w)}.get("${w}");`;
    r.write('pane.ts', 'class Pane {\n}\n'); r.commit('base');
    r.run('checkout', '-q', '-b', 'split');
    r.run('checkout', '-q', 'main');
    r.write('pane.ts', `class Pane {\n  load() {\n${twelve.map(line((w) => `this.${w}`)).map((x) => `    ${x}`).join('\n')}\n  }\n}\n`); r.commit('feat: recent load body (#9601)');
    r.run('checkout', '-q', 'split');
    r.run('merge', '-q', '--no-edit', 'main');
    r.write('pane.ts', 'class Pane {\n  load() { return load.call(this); }\n}\n');
    r.write('탭.ts', `export function load(this: Pane) {\n${twelve.map(line((w) => `this['${w}']`)).map((x) => `  ${x}`).join('\n')}\n}\n`);
    r.commit('refactor: move load into 탭.ts (#9602)');
    const res = detectStaleBaseRevert(r.dir, 'main', 'split', { movedRatio: 0.8 });
    expect(res.ok).toBe(true);
    expect(res.moved?.map((h) => h.file)).toEqual(['pane.ts']);
  } finally { rmSync(r.dir, { recursive: true, force: true }); }
});

test('land/STALE-BASE-REVERT-SPLIT-FAILOPEN: exemption only when the shard union carries every deleted key (partial · old owner · alias/anchor · re-indent refuse)', async () => {
  const scenario = failOpenScenarios[0]!;
  const root = mkdtempSync(join(tmpdir(), 'split-failopen-'));
  try {
    const args = { world: 'land', scenario: scenario.id, seed: 1, engine: 'legacy' as const };
    const result = await scenario.run({
      ...args, scenarioId: scenario.id, universeRoot: root,
      recorder: createSimWorldRecorder({ ...args, dir: join(root, 'rec') }),
      random: () => 0.5, device: () => { throw new Error('no devices'); },
        readProduct: () => { throw new Error('unexpected product read'); },
    });
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // 14 real git repos — minutes under HQ load, never the 5 s default

test('land/STALE-BASE-REVERT-SPLIT-FALSE-POSITIVE: a kept/renamed file edited by the PR (owner already in the merge-base) passes · a rollback or a dropped YAML key still refuses (#47518 · #47428 · #47534 r1bf)', async () => {
  const scenario = falsePositiveScenarios[0]!;
  const root = mkdtempSync(join(tmpdir(), 'split-fp-'));
  try {
    const args = { world: 'land', scenario: scenario.id, seed: 1, engine: 'legacy' as const };
    const result = await scenario.run({
      ...args, scenarioId: scenario.id, universeRoot: root,
      recorder: createSimWorldRecorder({ ...args, dir: join(root, 'rec') }),
      random: () => 0.5, device: () => { throw new Error('no devices'); },
        readProduct: () => { throw new Error('unexpected product read'); },
    });
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
