// SMART-MERGE-APPEND-UNION-CORRUPT (11-29 P0) — the two real breaks on REAL temp git repos, literal expected values:
//   #40165 search-bench.test.ts: both sides added the same test, one line different → the line union tore that line out
//          of its test and left it at top level (parses, but `parsed` is out of scope) → pushed, pregate focused red.
//   #39653 entry-input-line-repaint-pty.test.ts: both sides CREATED the file (empty base) → two versions interleaved
//          line by line → unparsable → pushed.
// Now: append-union only by whole block (statement · describe/test · YAML key), same key written differently → no union,
// and every resolved code file must parse before anything is pushed (→ LLM step / card).
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { GitWorld } from './fixture.js';
import { refresh, refreshSync, type SmartMergePolicy } from './api.js';
import { resolveFileStructurally } from './conflict-ladder.js';
import { blockAppendUnion, splitCodeBlocks, unionModeFor } from './block-union.js';
import { codeParseError, validSyntax } from './syntax-check.js';

setDefaultTimeout(120_000);
const worlds: GitWorld[] = [];
const world = (files?: Record<string, string>) => { const w = new GitWorld(files); worlds.push(w); return w; };
afterEach(() => { for (const w of worlds.splice(0)) w.dispose(); });

// 출처: #40885 — scene policy literals (SMART-MERGE-APPEND-UNION-CORRUPT · not policy.yaml)
const POLICY: SmartMergePolicy = { llmCap: { maxHunkLines: 200, maxFiles: 4, maxHunks: 8 },
  incident: { domain: 'smart-merge', severity: 'P2', by: 'train-manager', caseResults: ['conflict', 'guard', 'needs-force', 'needs-llm', 'error'], genuineRevertClass: 'stale-base-revert' }, historyDepth: 30 };
const req = (w: GitWorld, pr: number, head: string, branch: string) => ({ repo: w.land, pr, head, branch, lockDir: w.lockDir, handBusyCheck: () => null, policy: POLICY, caller: 'test' });

const HEAD = "import { expect, test } from 'bun:test';\n\ntest('first', () => {\n  expect(1).toBe(1);\n});\n";
const parity = (assertion: string) => `\ntest('parity counts hits', () => {\n  const parsed = { hits: 7 };\n  ${assertion}\n  expect(typeof parsed.hits).toBe('number');\n});\n`;

describe('ASI boundary between independently valid appends', () => {
  for (const terminator of ['', ';']) {
    test(`sync: refuses a parseable but behavior-changing join (base terminator ${JSON.stringify(terminator)})`, () => {
      const base = `function foo() {}\nfunction bar() {}${terminator}\n`;
      const theirs = base + 'foo()\n';
      const ours = base + '(bar)()\n';
      expect(() => new Function(theirs)()).not.toThrow();
      expect(() => new Function(ours)()).not.toThrow();
      const unsafe = base + 'foo()\n(bar)()\n';
      expect(validSyntax('src/asi.js', unsafe)).toBe(true);
      expect(() => new Function(unsafe)()).toThrow();
      const w = world({ 'src/asi.js': base });
      const h = w.onBranch('b', { 'src/asi.js': ours }, 'pr', 'main');
      w.onMain({ 'src/asi.js': theirs });
      const result = refreshSync(req(w, 90, h, 'b'));
      expect(result.result).toBe('needs-llm');
      expect(w.remoteHead('b')).toBe(h);
    });
  }
  test('sync: comment line after a semicolon-terminated statement still allows append-union, while unterminated code with trailing comment refuses', () => {
    const base = 'export const s0 = 0;\n// registry\n';
    const w = world({ 'src/entry.ts': base });
    const h = w.onBranch('pr', { 'src/entry.ts': `${base}register('pr1');\n` }, 'pr', 'main');
    w.onMain({ 'src/entry.ts': `${base}register('pr0');\n` });
    const ok = refreshSync(req(w, 91, h, 'pr'));
    expect(ok.result).toBe('merged');
    expect(w.show('pr', 'src/entry.ts')).toBe(`${base}register('pr0');\nregister('pr1');`);

    const w2 = world({ 'src/asi-comment.js': 'foo() // ;\n' });
    const h2 = w2.onBranch('pr', { 'src/asi-comment.js': 'foo() // ;\n(bar)();\n' }, 'pr', 'main');
    w2.onMain({ 'src/asi-comment.js': 'foo() // ;\nbaz();\n' });
    expect(refreshSync(req(w2, 92, h2, 'pr')).result).toBe('needs-llm');
  });
});

describe('#40165 shape — both sides add the same test, one line different', () => {
  test('sync: no union (same test name, different body) → needs-llm · branch not pushed', () => {
    const w = world({ 'src/bench.test.ts': HEAD });
    const h = w.onBranch('b', { 'src/bench.test.ts': HEAD + parity('expect(parsed.hits).toBe(7);') }, 'pr', 'main');
    w.onMain({ 'src/bench.test.ts': HEAD + parity('expect(parsed.hits).not.toBe(0);') });
    const r = refreshSync(req(w, 1, h, 'b'));
    expect(r.result).toBe('needs-llm');
    expect(w.remoteHead('b')).toBe(h);
  });
  test('async: the LLM step gets the file · its parsing answer (both assertions kept) is merged and pushed', async () => {
    const w = world({ 'src/bench.test.ts': HEAD });
    const h = w.onBranch('b', { 'src/bench.test.ts': HEAD + parity('expect(parsed.hits).toBe(7);') }, 'pr', 'main');
    w.onMain({ 'src/bench.test.ts': HEAD + parity('expect(parsed.hits).not.toBe(0);') });
    const seen: string[] = [];
    const r = await refresh({ ...req(w, 2, h, 'b'), llm: async (path) => { seen.push(path); return HEAD + parity('expect(parsed.hits).not.toBe(0);\n  expect(parsed.hits).toBe(7);'); } });
    expect(r.result).toBe('merged');
    expect(seen).toEqual(['src/bench.test.ts']);
    expect(w.show('b', 'src/bench.test.ts')).toBe("import { expect, test } from 'bun:test';\n\ntest('first', () => {\n  expect(1).toBe(1);\n});\n\ntest('parity counts hits', () => {\n  const parsed = { hits: 7 };\n  expect(parsed.hits).not.toBe(0);\n  expect(parsed.hits).toBe(7);\n  expect(typeof parsed.hits).toBe('number');\n});");
  });
  test('async: an unparsable LLM answer is not a resolution → card · branch not pushed', async () => {
    const w = world({ 'src/bench.test.ts': HEAD });
    const h = w.onBranch('b', { 'src/bench.test.ts': HEAD + parity('expect(parsed.hits).toBe(7);') }, 'pr', 'main');
    w.onMain({ 'src/bench.test.ts': HEAD + parity('expect(parsed.hits).not.toBe(0);') });
    const r = await refresh({ ...req(w, 3, h, 'b'), llm: async () => "test('parity counts hits', () => {\n  expect(parsed.hits).toBe(7);\n" });
    expect(r.result).toBe('conflict');
    expect(w.remoteHead('b')).toBe(h);
  });
});

describe('insertion location in the whole file', () => {
  test('GitWorld: insertions inside a function go to needs-llm without pushing', () => {
    const base = 'function run() {\n  const ready = true;\n}\n';
    const w = world({ 'src/location.ts': base });
    const h = w.onBranch('location', { 'src/location.ts': base.replace('}', '  console.log(1);\n}') }, 'pr', 'main');
    w.onMain({ 'src/location.ts': base.replace('}', '  console.log(2);\n}') });
    const r = refreshSync(req(w, 31, h, 'location'));
    expect(r.result).toBe('needs-llm');
    expect(w.remoteHead('location')).toBe(h);
  });
  test('GitWorld: top-level additions are unioned and pushed', () => {
    const base = 'const initial = 0;\n';
    const w = world({ 'src/location.ts': base });
    const h = w.onBranch('location', { 'src/location.ts': base + 'const ours = 1;\n' }, 'pr', 'main');
    w.onMain({ 'src/location.ts': base + 'const theirs = 2;\n' });
    const r = refreshSync(req(w, 32, h, 'location'));
    expect(r.result).toBe('merged');
    expect(w.show('location', 'src/location.ts')).toBe('const initial = 0;\nconst theirs = 2;\nconst ours = 1;');
  });
});

describe('#39653 shape — both sides create the same test file (empty base)', () => {
  const file = (label: string, extra: string) => `import { expect, test } from 'bun:test';\nimport { join } from 'node:path';\n\nconst SEED = '${label}';\n\ntest('repaints the input line', () => {\n  const p = join('a', SEED);\n${extra}  expect(p).toContain('a');\n});\n`;
  test('sync and async without LLM: nothing merged, branch not pushed', async () => {
    const w = world({ 'README.md': 'r\n' });
    const h = w.onBranch('n', { 'src/tui/repaint-pty.test.ts': file('pr', "  expect(p).toContain('pr');\n") }, 'pr', 'main');
    w.onMain({ 'src/tui/repaint-pty.test.ts': file('main', '') });
    const s = refreshSync(req(w, 4, h, 'n'));
    expect(s.result).toBe('needs-llm');
    const a = await refresh({ ...req(w, 5, h, 'n'), llm: async () => { throw new Error('no LLM in this scene'); } });
    expect(a.result).toBe('conflict');
    expect(w.remoteHead('n')).toBe(h);
  });
});

describe('append-union by block still merges real appends', () => {
  test('both sides append a different whole test at the end → both tests kept in order (main, then PR) · pushed', () => {
    const w = world({ 'src/x.test.ts': HEAD });
    const h = w.onBranch('t', { 'src/x.test.ts': `${HEAD}\ntest('pr adds', () => {\n  expect(2).toBe(2);\n});\n` }, 'pr', 'main');
    w.onMain({ 'src/x.test.ts': `${HEAD}\ntest('main adds', () => {\n  expect(3).toBe(3);\n});\n` });
    const r = refreshSync(req(w, 6, h, 't'));
    expect(r.result).toBe('merged');
    expect(w.show('t', 'src/x.test.ts')).toBe("import { expect, test } from 'bun:test';\n\ntest('first', () => {\n  expect(1).toBe(1);\n});\n\ntest('main adds', () => {\n  expect(3).toBe(3);\n});\n\ntest('pr adds', () => {\n  expect(2).toBe(2);\n});");
  });
  test('YAML: different top-level keys → both · the same key written differently → structured conflict', () => {
    const w = world({ 'cfg/a.yaml': 'schema: 1\n' });
    const h = w.onBranch('y', { 'cfg/a.yaml': 'schema: 1\npr:\n  on: true\n' }, 'pr', 'main');
    w.onMain({ 'cfg/a.yaml': 'schema: 1\nmain:\n  on: false\n' });
    expect(refreshSync(req(w, 7, h, 'y')).result).toBe('merged');
    expect(w.show('y', 'cfg/a.yaml')).toBe('schema: 1\nmain:\n  on: false\npr:\n  on: true');
    const v = world({ 'cfg/b.yaml': 'schema: 1\n' });
    const hv = v.onBranch('k', { 'cfg/b.yaml': 'schema: 1\nlimit:\n  max: 3\n' }, 'pr', 'main');
    v.onMain({ 'cfg/b.yaml': 'schema: 1\nlimit:\n  max: 5\n' });
    const conflict = refreshSync(req(v, 8, hv, 'k'));
    expect(conflict).toMatchObject({ result: 'conflict', remaining: [{ path: 'cfg/b.yaml' }] });
    expect(v.remoteHead('k')).toBe(hv);
  });
  test('a block union that still does not parse (the same name imported from two modules) → not pushed', () => {
    const w = world({ 'src/m.ts': 'export const v = 1;\n' });
    const h = w.onBranch('i', { 'src/m.ts': "import { a } from './x.js';\nexport const v = 1;\n" }, 'pr', 'main');
    w.onMain({ 'src/m.ts': "import { a } from './y.js';\nexport const v = 1;\n" });
    expect(refreshSync(req(w, 9, h, 'i')).result).toBe('needs-llm');
    expect(w.remoteHead('i')).toBe(h);
  });
});

describe('block boundaries and the parse gate (pure)', () => {
  test('union mode by path: code · yaml · line records · none', () => {
    expect(['a.ts', 'b.tsx', 'c.mjs', 'd.yaml', 'e.yml', 'f.md', 'g.tsv', 'CODEOWNERS', 'h.sh', 'i.py'].map(unionModeFor))
      .toEqual(['code', 'code', 'code', 'yaml', 'yaml', 'line', 'line', 'line', null, null]);
  });
  test('an insertion that does not end on a block boundary has no blocks', () => {
    expect(splitCodeBlocks(['test(\'x\', () => {', '  expect(1).toBe(1);'])).toBeNull();
    expect(splitCodeBlocks(['  expect(1).toBe(1);', '});'])).toBeNull();
    expect(splitCodeBlocks(['const a =', '  1;'])!.map(b => b.key)).toEqual(['decl:a']);
    expect(blockAppendUnion('', 'const a = 1;\n', 'const a = 2;\n', 'code')).toBeNull();
    expect(blockAppendUnion('', "  'pr',\n", "  'main',\n", 'code')).toBeNull(); // comma-list fragments are not explicit statements
  });
  test('the #40165 hunk itself: structural step leaves it for the next step', () => {
    const t = (a: string) => `test('parity', () => {\n  const parsed = { hits: 7 };\n  ${a}\n});\n`;
    const text = `<<<<<<< ours\n${t('expect(parsed.hits).toBe(7);')}||||||| base\n=======\n${t('expect(parsed.hits).not.toBe(0);')}>>>>>>> theirs\n`;
    const r = resolveFileStructurally('src/s.test.ts', text)!;
    expect([r.rules.length, r.left.length]).toEqual([0, 1]);
  });
  test('parse gate: JS/TS via the transpiler · JSON / YAML via their parsers', () => {
    expect(codeParseError('a.ts', 'const a = 1;\n')).toBeNull();
    expect(codeParseError('a.ts', "import { a } from './x.js';\nimport { a } from './y.js';\n")).toContain('already been declared');
    expect(validSyntax('a.ts', 'test(\'x\', () => {\n')).toBe(false);
    expect(validSyntax('a.tsx', 'export const v = <div>{1}</div>;\n')).toBe(true);
    expect(validSyntax('a.json', '{"a":1,}')).toBe(false);
    expect(validSyntax('a.yaml', 'a: 1\na: 2\n')).toBe(false);
    expect(validSyntax('a.md', '<<< not code')).toBe(true);
  });
});
