import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveAlwaysRatchetTests } from './always-ratchets.js';
import { parse } from 'yaml';
import { allowedHomeTops, findHostPathLiterals, runHostPathLiteralsGate } from './host-path-literals.js';

const diff = (line: string) => `diff --git a/src/example.ts b/src/example.ts\n--- a/src/example.ts\n+++ b/src/example.ts\n@@ -0,0 +1 @@\n+${line}\n`;
const quiet = () => {};

function gitDiff(before: string, after: string): string {
  const root = mkdtempSync(join(tmpdir(), 'host-path-diff-'));
  try {
    mkdirSync(join(root, 'old'));
    mkdirSync(join(root, 'new'));
    writeFileSync(join(root, 'old/example.ts'), before);
    writeFileSync(join(root, 'new/example.ts'), after);
    const result = spawnSync('git', ['diff', '--no-index', '--no-color', '--', 'old/example.ts', 'new/example.ts'], { cwd: root, encoding: 'utf8' });
    expect(result.status).toBe(1);
    return result.stdout;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('real git diff rejects a multiline new literal and preserves unchanged baseline expressions', () => {
  const baseline = "const old = join(\n  homedir(),\n  'legacy-bench');\n";
  const added = "const next = join(\n  homedir(),\n  'new-bench');\n";
  expect(runHostPathLiteralsGate({ diff: gitDiff(baseline, baseline + added), log: quiet })).toBe(1);
  expect(runHostPathLiteralsGate({ diff: gitDiff(baseline, baseline + 'const unrelated = true;\n'), log: quiet })).toBe(0);
  expect(runHostPathLiteralsGate({ diff: gitDiff(baseline, baseline.replace('legacy-bench', 'new-bench')), log: quiet })).toBe(1);
});

test('real git diff rejects an executable call with an intervening comment', () => {
  const change = gitDiff('', "const value = join(homedir(), /* 경로 */ 'new-bench');\n");
  expect(runHostPathLiteralsGate({ diff: change, log: quiet })).toBe(1);
});

test('real git diff accepts examples in block comments and strings', () => {
  const change = gitDiff('', `/* join(homedir(), 'new-bench') */\nconst example = "join(homedir(), 'new-bench')";\n`);
  expect(runHostPathLiteralsGate({ diff: change, log: quiet })).toBe(0);
});

test('always-ratchet gate discovers this worktree check', () => {
  expect(resolveAlwaysRatchetTests(join(import.meta.dir, '../..'))).toContain('scripts/ratchets/host-path-literals.test.ts');
});

test('rejects a new top-level home path literal', () => {
  expect(runHostPathLiteralsGate({ diff: diff("join(homedir(),'new-bench')"), log: quiet })).toBe(1);
});

test('accepts hostPath and unrelated changes', () => {
  expect(runHostPathLiteralsGate({ diff: diff("hostPath('evidence')"), log: quiet })).toBe(0);
  expect(runHostPathLiteralsGate({ diff: diff('const value = 1'), log: quiet })).toBe(0);
});

test('the unchanged main baseline passes', () => {
  expect(runHostPathLiteralsGate({ diff: '', log: quiet })).toBe(0);
});

// FULL-TREE-RATCHET-TIMEOUTS: a whole-worktree scan — 0.45 s alone, but 5.0 s (the bun default bound) inside the pregate rules stage on a
// loaded host (#47147 pregate RED · minim5 12-17 08:59 · «timed out after 5000ms») → its own bound, not the default one.
const WHOLE_TREE_SCAN_TIMEOUT_MS = 60_000; // 출처: #47147 pregate 실측 5.0 s 초과(minim5 부하) · 로컬 0.45 s · 넉넉한 상한(시험이 재는 것은 래칫 결과 · 속도 아님)
test('the current worktree obeys the host path ratchet', () => {
  expect(runHostPathLiteralsGate()).toBe(0);
}, WHOLE_TREE_SCAN_TIMEOUT_MS);

test('a Swift file the TypeScript parser cannot read is still scanned, with the right line', () => {
  const before = 'let task = Task { @MainActor in await createSession() }\n';
  const files = { 'apps/ios/A.swift': { before, after: `${before}let a = "~/.new-place/x"\n` } };
  expect(findHostPathLiterals('', [], files)).toEqual([{ file: 'apps/ios/A.swift', line: 2, text: '~/.new-place/x' }]);
  expect(findHostPathLiterals('', [], { 'apps/ios/A.swift': { before, after: `${before}\n` } })).toEqual([]);
});

test('real git diff detects a changed path beyond hunk context', () => {
  const before = "const value = join(\n  homedir(),\n  /* one\n   * two\n   * three\n   * four\n   */\n  'legacy-bench');\n";
  const after = before.replace('legacy-bench', 'new-bench');
  expect(runHostPathLiteralsGate({ diff: gitDiff(before, after), files: { 'new/example.ts': { before, after } }, log: quiet })).toBe(1);
});

test('real git diff preserves multiline comment and template contexts', () => {
  const before = "/*\n one\n two\n three\n four\n example\n */\nconst sample = `\n one\n two\n three\n four\n example\n`;\n";
  const after = before.replaceAll('example', "join(homedir(), 'new-bench')");
  expect(runHostPathLiteralsGate({ diff: gitDiff(before, after), files: { 'new/example.ts': { before, after } }, log: quiet })).toBe(0);
});

test('real git diff accepts a comment added between existing arguments', () => {
  const before = "const value = join(\n  homedir(),\n  'legacy-bench');\n";
  const after = before.replace("  'legacy", "  /* explanation */\n  'legacy");
  expect(runHostPathLiteralsGate({ diff: gitDiff(before, after), files: { 'new/example.ts': { before, after } }, log: quiet })).toBe(0);
});

test('the shipped policy allows the instance root and tool dot dirs but not a new top-level (12-11 host maint)', () => {
  const allowed = allowedHomeTops(parse(readFileSync(join(import.meta.dir, '../../graphs/policies/elan-workdir.yaml'), 'utf8')));
  const file = (line: string) => ({ 'src/example.ts': { before: '', after: `import { homedir } from 'node:os';\nimport { join } from 'node:path';\n${line}\n` } });
  for (const ok of ["join(homedir(), '.elanous', 'x')", "join(homedir(), '.claude')", "join(homedir(), 'elanous', 'work')"]) {
    expect(findHostPathLiterals('', allowed, file(ok))).toEqual([]);
  }
  expect(findHostPathLiterals('', allowed, file("join(homedir(), 'tmp-op-review')")).length).toBe(1);
  expect(findHostPathLiterals('', allowed, file("join(homedir(), 'elanous-hq', 'seat-state')"))).toHaveLength(1);
  expect(() => allowedHomeTops({ host_layout: { root: '/abs' } })).toThrow('invalid host_layout.root');
});

test('home literals report the added line and cannot trade against a removed baseline path', () => {
  for (const [file, line] of [
    ['src/path.ts', "const path = '~/new-bench';"],
    ['scripts/path.sh', 'cd "$HOME/new-bench"'],
    ['graphs/path.yaml', 'path: ~/new-bench'],
    ['graphs/step.yaml', "run: join(homedir(),'new-bench')"],
  ] as const) {
    const before = line.replace('new-bench', 'legacy');
    const files = { [file]: { before, after: '\n' + line } };
    expect(findHostPathLiterals('', [], files)).toEqual([expect.objectContaining({ file, line: 2 })]);
    expect(runHostPathLiteralsGate({ diff: '', files: { [file]: { before, after: '\n' + before } }, log: quiet })).toBe(0);
    expect(runHostPathLiteralsGate({ diff: '', files: { [file]: { before, after: before + '\n' + before } }, log: quiet })).toBe(1);
    expect(runHostPathLiteralsGate({ diff: diff(line).replaceAll('src/example.ts', file), log: quiet })).toBe(1);
  }
});

test('policy roots and cache producer are accepted', () => {
  expect(findHostPathLiterals(diff("const paths = ['~/elanous/work', '$HOME/.claude/config']"), ['elanous', '.claude'])).toEqual([]);
  expect(runHostPathLiteralsGate({ diff: diff("hostPath('cache',{id:'new-bench'})"), log: quiet })).toBe(0);
});
