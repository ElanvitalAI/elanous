// SUP-SMART-MERGE-ONE (대표 11-29 21:5x «충분한 시뮬레이션으로 검증») — the one kit/smart-merge API over REAL temp git repos
// (real merge / merge-tree / conflicts), seeds 1..5 × two engines (sync in-tick ladder · async capsule ladder).
// Expected values are literals written from the scenario, never computed by the code under test.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { GitWorld } from './fixture.js';
import { refresh, refreshSync, deletionLines, handBusy, isCase, caseFor, loadSmartMergePolicy, type SmartMergePolicy } from './api.js';
import { gitAt } from '../../git-fs/smart-run.js';

setDefaultTimeout(120_000);
const worlds: GitWorld[] = [];
const world = (files?: Record<string, string>) => { const w = new GitWorld(files); worlds.push(w); return w; };
afterEach(() => { for (const w of worlds.splice(0)) w.dispose(); });

// 출처: #40885 — scene policy values (small caps so the scenes cross them · literals, not policy.yaml)
const POLICY: SmartMergePolicy = { llmCap: { maxHunkLines: 12, maxFiles: 2, maxHunks: 3 },
  incident: { domain: 'smart-merge', severity: 'P2', by: 'train-manager', caseResults: ['conflict', 'guard', 'needs-force', 'needs-llm', 'error'], genuineRevertClass: 'stale-base-revert' }, historyDepth: 30 };
const FREE = () => null;
const SEEDS = [1, 2, 3, 4, 5] as const;
type Engine = 'sync' | 'async';
const ENGINES: Engine[] = ['sync', 'async'];
const run = (e: Engine, w: GitWorld, pr: number, head: string, branch: string, extra: Record<string, unknown> = {}) => {
  const req = { repo: w.land, pr, head, branch, lockDir: w.lockDir, handBusyCheck: FREE, policy: POLICY, caller: 'sim', ...extra };
  return e === 'sync' ? Promise.resolve(refreshSync(req)) : refresh({ ...req, llm: async () => { throw new Error('no LLM in this scene'); } });
};

test('an independently added identical file absorbed by main is not pushed after an LLM resolution', async () => {
  const w = world({ 'src/conflict.ts': 'base();\n' });
  const head = w.onBranch('pr', { 'src/shared.ts': 'shared();\n', 'src/conflict.ts': 'pr();\n' }, 'pr', 'main');
  w.onMain({ 'src/shared.ts': 'shared();\n', 'src/conflict.ts': 'main();\n' });
  let calls = 0; let pushes = 0;
  const result = await refresh({ repo: w.land, pr: 47547, head, branch: 'pr', lockDir: w.lockDir,
    gitFor: cwd => (args, opts) => { if (args[0] === 'push') pushes++; return gitAt(cwd)(args, opts); },
    handBusyCheck: FREE, policy: POLICY, llm: async () => { calls++; return 'pr();\nmain();\n'; } });
  expect(calls).toBe(1);
  expect(pushes).toBe(0);
  expect(result).toMatchObject({ result: 'conflict', ownChangeMoved: true });
  expect('card' in result && result.card).toContain('the author merges main');
  expect(w.remoteHead('pr')).toBe(head);
});

test('a blank line both the PR and main added does not block the push of a clean LLM resolution elsewhere', async () => {
  const w = world({ 'src/list.ts': 'a();\nb();\nc();\n', 'src/t.ts': "const t = 'base';\n" });
  const head = w.onBranch('pr', { 'src/list.ts': 'a();\nb();\n\nc();\n', 'src/t.ts': "const t = 'pr';\n" }, 'pr', 'main');
  w.onMain({ 'src/list.ts': 'a();\nb();\n\nc();\n', 'src/t.ts': "const t = 'main';\n" });
  let calls = 0; let pushes = 0;
  const result = await refresh({ repo: w.land, pr: 47547, head, branch: 'pr', lockDir: w.lockDir,
    gitFor: cwd => (args, opts) => { if (args[0] === 'push') pushes++; return gitAt(cwd)(args, opts); },
    handBusyCheck: FREE, policy: POLICY, llm: async () => { calls++; return "const t = 'pr';\nconst t2 = 'main';\n"; } });
  expect(calls).toBe(1);
  expect(pushes).toBe(1);
  expect(result).toMatchObject({ result: 'merged', pushed: true });
  expect(w.remoteHead('pr')).not.toBe(head);
  expect(w.show('pr', 'src/list.ts')).toBe('a();\nb();\n\nc();');
  expect(w.show('pr', 'src/t.ts')).toBe("const t = 'pr';\nconst t2 = 'main';");
});

test('one surviving call cannot account for two PR additions in an LLM merge', async () => {
  const w = world({ 'src/setup.ts': 'setupBase();\n' });
  const head = w.onBranch('pr', { 'src/setup.ts': 'step();\nstep();\n' }, 'pr', 'main');
  w.onMain({ 'src/setup.ts': 'setupMain();\n' });
  let calls = 0;
  const result = await refresh({ repo: w.land, pr: 47547, head, branch: 'pr', lockDir: w.lockDir,
    handBusyCheck: FREE, policy: POLICY, llm: async () => { calls++; return 'step();\nsetupMain();\n'; } });
  expect(calls).toBe(1);
  expect(result).toMatchObject({ result: 'conflict', ownChangeMoved: true });
  expect('card' in result && result.card).toContain('src/setup.ts:1: step();');
  expect('card' in result && result.card).toContain('the author merges main');
  expect(w.remoteHead('pr')).toBe(head);
});

describe('SUP-SMART-MERGE-ONE · mechanical resolution (both engines · seeds 1..5)', () => {
  for (const seed of SEEDS) for (const e of ENGINES) {
    test(`seed ${seed} ${e}: both sides append to the same list → merged, both entries kept, plain push`, async () => {
      const w = world({ [`src/reg${seed}.ts`]: "export const R = [\n  'a',\n];\n" });
      const h = w.onBranch(`pr${seed}`, { [`src/reg${seed}.ts`]: `export const R = [\n  'a',\n  'pr${seed}',\n];\n` }, 'pr', 'main');
      w.onMain({ [`src/reg${seed}.ts`]: `export const R = [\n  'a',\n  'main${seed}',\n];\n` });
      const r = await run(e, w, 100 + seed, h, `pr${seed}`);
      expect(r.result).toBe('merged');
      expect(w.show(`pr${seed}`, `src/reg${seed}.ts`)).toBe(`export const R = [\n  'a',\n  'main${seed}',\n  'pr${seed}',\n];`);
    });
    test(`seed ${seed} ${e}: import lines both sides → import union`, async () => {
      const w = world({ 'src/m.ts': "import { a } from './x.js';\nexport const v = a;\n" });
      const h = w.onBranch('imp', { 'src/m.ts': `import { a, p${seed} } from './x.js';\nexport const v = a;\n` }, 'pr', 'main');
      w.onMain({ 'src/m.ts': `import { a, m${seed} } from './x.js';\nexport const v = a;\n` });
      const r = await run(e, w, 200 + seed, h, 'imp');
      expect(r.result).toBe('merged');
      expect(w.show('imp', 'src/m.ts')).toBe(`import { a, m${seed}, p${seed} } from './x.js';\nexport const v = a;`);
    });
  }
});

describe('SUP-SMART-MERGE-ONE · append-union would break TS (SMART-MERGE-APPEND-UNION-CORRUPT · both engines · seeds 1..5)', () => {
  for (const seed of SEEDS) for (const e of ENGINES) {
    test(`seed ${seed} ${e}: both sides add the same test, one line different → no union · nothing pushed`, async () => {
      const top = "import { expect, test } from 'bun:test';\n";
      const par = (a: string) => `${top}\ntest('parity ${seed}', () => {\n  const parsed = { hits: ${seed} };\n  ${a}\n});\n`;
      const w = world({ 'src/bench.test.ts': top });
      const h = w.onBranch('u', { 'src/bench.test.ts': par(`expect(parsed.hits).toBe(${seed});`) }, 'pr', 'main');
      w.onMain({ 'src/bench.test.ts': par('expect(parsed.hits).not.toBe(0);') });
      const r = await run(e, w, 600 + seed, h, 'u');
      expect(r.result).toBe(e === 'sync' ? 'needs-llm' : 'conflict');
      expect(w.remoteHead('u')).toBe(h);
    });
  }
});

describe('SUP-SMART-MERGE-ONE · LLM step (async engine)', () => {
  const sameLine = (w: GitWorld, n: number) => {
    const h = w.onBranch('f', { 'src/t.ts': `const t = 'pr${n}';\n` }, 'pr', 'main');
    w.onMain({ 'src/t.ts': `const t = 'main${n}';\n` });
    return h;
  };
  test('r1ed #46943: main edits both context lines · the LLM drops the PR line · a later equal line does not stand in → card, branch unchanged', async () => {
    const w = world({ 'src/r.ts': 'setup();\nrun();\ntail();\nregister(x);\nrun();\n' });
    const h = w.onBranch('f', { 'src/r.ts': 'setup();\nregister(x);\nrun();\ntail();\nregister(x);\nrun();\n' }, 'pr', 'main');
    w.onMain({ 'src/r.ts': 'setup2();\nrun2();\ntail();\nregister(x);\nrun();\n' });
    const r = await refresh({ repo: w.land, pr: 777, head: h, branch: 'f', lockDir: w.lockDir, handBusyCheck: FREE, policy: POLICY,
      llm: async () => 'setup2();\nrun2();\ntail();\nregister(x);\nrun();\n' });
    // refused before any push — by the revert guard (own hunk lost) or by the own-change check; either way push 0 · a card
    expect(['conflict', 'guard']).toContain(r.result);
    expect('card' in r && !!r.card).toBe(true);
    expect(w.remoteHead('f')).toBe(h);
  });
  for (const seed of SEEDS) {
    test(`seed ${seed}: small hunk within the cap → LLM resolves with BOTH features' context`, async () => {
      const w = world({ 'src/t.ts': "const t = 'base';\n" });
      const h = sameLine(w, seed);
      const seen: Array<string | undefined> = [];
      const r = await refresh({ repo: w.land, pr: 300 + seed, head: h, branch: 'f', lockDir: w.lockDir, handBusyCheck: FREE, policy: POLICY,
        feature: { block: `cell A wants t=${seed}0 · cell B wants t=${seed}1 for a different caller` },
        // SMART-MERGE-LLM-NO-PUSH-ON-OWN-CHANGE: the resolution keeps the PR's own line and adds main's beside it
        llm: async (_p, _t, _wt, ctx) => { seen.push(ctx); return `const t = 'pr${seed}';\nconst t2 = 'main${seed}';\n`; } });
      expect(r.result).toBe('merged');
      expect(seen).toEqual([`cell A wants t=${seed}0 · cell B wants t=${seed}1 for a different caller`]);
      expect(w.show('f', 'src/t.ts')).toBe(`const t = 'pr${seed}';\nconst t2 = 'main${seed}';`);
    });
    test(`seed ${seed}: a 20 000-line new file beside an LLM conflict → a verdict, never an exception (explicit stack)`, async () => {
      const w = world({ 'src/t.ts': "const t = 'base';\n" });
      const big = Array.from({ length: 20_000 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n';
      const h = w.onBranch('f', { 'src/t.ts': `const t = 'pr${seed}';\n`, 'src/big.ts': big }, 'pr', 'main');
      w.onMain({ 'src/t.ts': `const t = 'main${seed}';\n` });
      const r = await refresh({ repo: w.land, pr: 600 + seed, head: h, branch: 'f', lockDir: w.lockDir, handBusyCheck: FREE, policy: POLICY,
        llm: async () => `const t = 'pr${seed}';\nconst t2 = 'main${seed}';\n` });
      expect(r.result).toBe('merged');
    });
    test(`seed ${seed}: a merged-result read failure at the entry point → conflict card · nothing pushed (fail closed)`, async () => {
      const w = world({ 'src/t.ts': "const t = 'base';\n" });
      const h = sameLine(w, seed);
      // r1bd #46943 ②: `git show <merged sha>:<path>` fails inside smartRefresh (the own-change check's read) — never a push
      const mainSha = w.remoteHead('main');
      const known = [h, mainSha, w.a(['merge-base', h, mainSha])]; // head · main · merge-base reads stay real (semantic guard) — only the merged result fails
      const failShow = (cwd: string) => { const g = gitAt(cwd); return (args: readonly string[], o?: Parameters<typeof g>[1]) =>
        args[0] === 'show' && /^[0-9a-f]{40}:/u.test(args[1] ?? '') && !known.some((k) => (args[1] ?? '').startsWith(k)) ? { status: 128, stdout: '', stderr: 'fatal: injected' } : g(args, o); };
      const r = await refresh({ repo: w.land, pr: 500 + seed, head: h, branch: 'f', lockDir: w.lockDir, handBusyCheck: FREE, policy: POLICY, gitFor: failShow,
        llm: async () => `const t = 'pr${seed}';\nconst t2 = 'main${seed}';\n` });
      expect(r).toMatchObject({ result: 'conflict', ownChangeMoved: true });
      expect('card' in r ? r.card : '').toContain('unreadable');
      expect(w.show('f', 'src/t.ts')).toBe(`const t = 'pr${seed}';`);
    });
    test(`seed ${seed}: LLM resolution that rewrites the PR's own line → conflict card · nothing pushed (#46890)`, async () => {
      const w = world({ 'src/t.ts': "const t = 'base';\n" });
      const h = sameLine(w, seed);
      const r = await refresh({ repo: w.land, pr: 400 + seed, head: h, branch: 'f', lockDir: w.lockDir, handBusyCheck: FREE, policy: POLICY,
        llm: async () => `const t = ${seed}0;\nconst t2 = ${seed}1;\n` });
      expect(r).toMatchObject({ result: 'conflict', ownChangeMoved: true });
      expect('card' in r ? r.card : '').toContain(`src/t.ts:1: const t = 'pr${seed}';`);
      expect(w.show('f', 'src/t.ts')).toBe(`const t = 'pr${seed}';`);
    });
    test(`seed ${seed}: hunk over llm_cap.max_hunk_lines → card, the LLM is never called, nothing pushed`, async () => {
      const big = (tag: string) => Array.from({ length: 8 }, (_, i) => `const x${i} = '${tag}${seed}';`).join('\n') + '\n';
      const w = world({ 'src/big.ts': big('base') });
      const h = w.onBranch('b', { 'src/big.ts': big('pr') }, 'pr', 'main');
      w.onMain({ 'src/big.ts': big('main') });
      let calls = 0;
      const r = await refresh({ repo: w.land, pr: 400 + seed, head: h, branch: 'b', lockDir: w.lockDir, handBusyCheck: FREE, policy: POLICY, llm: async () => { calls++; return ''; } });
      expect(r.result).toBe('conflict');
      expect(calls).toBe(0);
      expect(r.result === 'conflict' && r.llmCapped).toBe('src/big.ts hunk of 24 line(s) > llm_cap.max_hunk_lines 12');
      expect(w.remoteHead('b')).toBe(h);
      expect(isCase(r, POLICY)).toBe(true);
    });
    test(`seed ${seed}: the two cells' done-when clash → LLM answers FEATURE-CLASH → card «feature decision», nothing pushed`, async () => {
      const w = world({ 'src/t.ts': "const t = 'base';\n" });
      const h = sameLine(w, seed);
      const r = await refresh({ repo: w.land, pr: 500 + seed, head: h, branch: 'f', lockDir: w.lockDir, handBusyCheck: FREE, policy: POLICY,
        feature: { block: `cell A done-when t is ${seed}0 · cell B done-when t is ${seed}1` }, llm: async () => 'FEATURE-CLASH' });
      expect(r.result).toBe('conflict');
      expect(r.result === 'conflict' && r.featureClash).toBe(true);
      expect(r.result === 'conflict' && r.card.includes(`FEATURE DECISION NEEDED`) && r.card.includes(`cell A done-when t is ${seed}0`)).toBe(true);
      expect(caseFor(500 + seed, 'author-seat', r, POLICY).why).toBe('feature decision needed — both authors and the cells\' coordinator');
      expect(w.remoteHead('f')).toBe(h);
    });
  }
  test('no policy (unreadable policy.yaml) → no LLM step: the async call degrades to the sync ladder (needs-llm)', async () => {
    const w = world({ 'src/t.ts': "const t = 'base';\n" });
    const h = sameLine(w, 7);
    let calls = 0;
    const r = await refresh({ repo: w.land, pr: 599, head: h, branch: 'f', lockDir: w.lockDir, handBusyCheck: FREE, policy: null, llm: async () => { calls++; return 'x\n'; } });
    expect([r.result, calls]).toEqual(['needs-llm', 0]);
  });
});

describe('SUP-SMART-MERGE-ONE · refusals stay refusals', () => {
  for (const e of ENGINES) {
    test(`${e}: a hand works on the branch (uncommitted) → hand-busy, nothing pushed`, async () => {
      const w = world({ 'a.txt': 'a\n' });
      const h = w.onBranch('h', { 'a.txt': 'a\nb\n' }, 'pr', 'main');
      w.onMain({ 'z.txt': 'z\n' });
      const r = await run(e, w, 600, h, 'h', { handBusyCheck: () => 'hand worktree /x has uncommitted changes on h' });
      expect(r).toEqual({ result: 'hand-busy', why: 'hand worktree /x has uncommitted changes on h' });
      expect(w.remoteHead('h')).toBe(h);
    });
    test(`${e}: the remote refuses the plain push as non-fast-forward → needs-force (never forced)`, async () => {
      const w = world({ 'a.txt': 'a\n' });
      const h = w.onBranch('nf', { 'a.txt': 'a\nb\n' }, 'pr', 'main');
      w.onMain({ 'z.txt': 'z\n' });
      const gitFor = (cwd: string) => { const g = gitAt(cwd); return (args: readonly string[], o?: Parameters<typeof g>[1]) => args[0] === 'push' ? { status: 1, stdout: '', stderr: ' ! [rejected] nf -> nf (non-fast-forward)' } : g(args, o); };
      const r = await run(e, w, 601, h, 'nf', { gitFor });
      expect(r.result).toBe('needs-force');
      expect(w.remoteHead('nf')).toBe(h);
      expect(isCase(r, POLICY)).toBe(true);
    });
  }
  test('handBusy() over real worktrees: dirty tracked file → busy · clean → free', () => {
    const w = world({ 'a.txt': 'a\n' });
    const h = w.onBranch('wt', { 'a.txt': 'a\nb\n' }, 'pr', 'main');
    w.checkout('main');
    const wt = `${w.root}/hand-wt`;
    w.l(['fetch', '-q', 'origin', 'wt:wt']); w.l(['worktree', 'add', '-q', wt, 'wt']);
    expect(handBusy(w.land, 'wt', h)).toBe(null);
    require('node:fs').writeFileSync(`${wt}/a.txt`, 'dirty\n');
    expect(handBusy(w.land, 'wt', h)).toBe(`hand worktree ${require('node:fs').realpathSync(wt)} has uncommitted changes on wt`);
  });
  test('two calls on the same PR at once → exactly one runs, the other is busy', async () => {
    const w = world({ 'a.txt': 'a\n' });
    const h = w.onBranch('c', { 'a.txt': 'a\nb\n' }, 'pr', 'main');
    w.onMain({ 'z.txt': 'z\n' });
    let release: () => void = () => {};
    const gate = new Promise<void>(r => { release = r; });
    const slow = refresh({ repo: w.land, pr: 700, head: h, branch: 'c', lockDir: w.lockDir, handBusyCheck: FREE, policy: POLICY,
      llm: async () => { await gate; return ''; } });
    const second = refreshSync({ repo: w.land, pr: 700, head: h, branch: 'c', lockDir: w.lockDir, handBusyCheck: FREE });
    release();
    const first = await slow;
    expect([first.result, second.result].sort()).toEqual(['busy', 'merged']);
  });
});

describe('SUP-SMART-MERGE-ONE · intended-removal lines (stale-base-revert)', () => {
  const lines = (tag: string, n = 12) => Array.from({ length: n }, (_, i) => `export const ${tag}${i} = ${i};`).join('\n') + '\n';
  test('PR rewrites the lines another recent PR added (new content, not an old copy) → intended line generated, ok', () => {
    const w = world({ 'src/x.ts': 'export const keep = 1;\n' });
    w.onBranch('rw', { 'b.txt': 'b\n' }, 'start', 'main');
    w.onMain({ 'src/x.ts': `export const keep = 1;\n${lines('other')}` }, 'feat: other PR (#9001)');
    w.mergeMainInto('rw');
    const h = w.onBranch('rw', { 'src/x.ts': 'export const keep = 1;\nexport const replaced = true;\n' }, 'refactor: replace other block');
    w.l(['fetch', '-q', 'origin']);
    const v = deletionLines(w.land, { mainRef: 'origin/main', head: h, body: '', policy: POLICY });
    expect(v.ok).toBe(true);
    expect(v.lines).toEqual(['의도된 삭제: src/x.ts (smart-merge: the PR rewrites these lines — no stale copy of main)']);
  });
  test('genuine revert: the branch commits an OLD copy of a file main just grew (a stale copy) → refusal stays', () => {
    const w = world({ 'src/x.ts': 'export const keep = 1;\n' });
    w.onBranch('st', { 'b.txt': 'b\n' }, 'start', 'main');
    w.onMain({ 'src/x.ts': `export const keep = 1;\n${lines('other')}` }, 'feat: other PR (#9002)');
    w.mergeMainInto('st');
    const h = w.onBranch('st', { 'src/x.ts': 'export const keep = 1;\n', 'b.txt': 'b2\n' }, 'oops: stale copy');
    w.l(['fetch', '-q', 'origin']);
    const v = deletionLines(w.land, { mainRef: 'origin/main', head: h, body: '', policy: POLICY });
    expect(v.ok).toBe(false);
    expect(v.lines).toEqual([]);
    expect(v.genuine.map(g => [g.file, g.lines])).toEqual([['src/x.ts', 12]]);
  });
  test('the shipped policy.yaml parses (LLM cap · incident domain)', () => {
    const p = loadSmartMergePolicy();
    expect(p?.llmCap).toEqual({ maxHunkLines: 60, maxFiles: 4, maxHunks: 8 });
    expect(p?.incident.domain).toBe('smart-merge');
  });
});
