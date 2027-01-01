// FAULT-GONE-MOVED-CLOSED-OR-TESTS-ONLY — A failure that is gone closes its cell also when the test moved, the repair never landed, or the repair changed only tests.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { closeGoneFaults, readTestReadings } from './src/release-loop/fault-gone.ts';
import { addItem, listChecklist, setItem } from './src/release-loop/checklist.ts';

const root = process.argv[1], failures = [], V = '9.9.9', now = new Date('2026-12-26T00:00:00Z');
setElanousConfigDir(root);
const want = (label, yes, seen) => { if (!yes) failures.push(label + ': expected true, observed ' + JSON.stringify(seen)); };

const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...a], { encoding: 'utf8' }).trim();
const writeRepoFile = (rel, content) => { const p = join(repo, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, content); };
const commitFile = (rel, content, msg) => { writeRepoFile(rel, content); git('add', rel); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD'); };

process.env.GIT_COMMITTER_DATE = new Date(Date.now() + 3_600_000).toISOString(); // this main is newer than the cells below
git('init', '-q', '-b', 'main');
// Base files on main
writeRepoFile('src/new-moved.test.ts', "import { describe, test, expect } from 'bun:test';\ndescribe('suite', () => { test('moved case', () => { expect(1).toBe(1); }); });\n");
writeRepoFile('src/dup-a.test.ts', "import { describe, test, expect } from 'bun:test';\ndescribe('suite', () => { test('dup case', () => { expect(1).toBe(1); }); });\n");
writeRepoFile('src/dup-b.test.ts', "import { describe, test, expect } from 'bun:test';\ndescribe('suite', () => { test('dup case', () => { expect(1).toBe(1); }); });\n");
writeRepoFile('src/closed-pr.test.ts', "import { test, expect } from 'bun:test';\ntest('closed case', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/open-pr.test.ts', "import { test, expect } from 'bun:test';\ntest('open case', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/unreadable-pr.test.ts', "import { test, expect } from 'bun:test';\ntest('unreadable case', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/safe-fix.test.ts', "import { test, expect } from 'bun:test';\ntest('safe case', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/product-fix.test.ts', "import { test, expect } from 'bun:test';\ntest('product case', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/product.ts', "export const x = 1;\n");
writeRepoFile('src/del-target.test.ts', "import { test, expect } from 'bun:test';\ntest('del target', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/victim.test.ts', "import { test, expect } from 'bun:test';\ntest('victim', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/rm-title.test.ts', "import { test, expect } from 'bun:test';\ntest('keep me', () => { expect(1).toBe(1); });\ntest('gone title', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/skip-marker.test.ts', "import { test, expect } from 'bun:test';\ntest('skip case', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/timeout-inc.test.ts', "import { test, expect } from 'bun:test';\ntest('timeout case', () => { expect(1).toBe(1); }, 5000);\n");
writeRepoFile('src/fewer-checks.test.ts', "import { test, expect } from 'bun:test';\ntest('checks case', () => { expect(1).toBe(1); expect(2).toBe(2); });\n");
writeRepoFile('src/expect-changed.test.ts', "import { test, expect } from 'bun:test';\ntest('expect case', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/billing-fix.test.ts', "import { test, expect } from 'bun:test';\ntest('billing case', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/secret-test.test.ts', "import { test, expect } from 'bun:test';\ntest('token leak case', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/perm-file.test.ts', "import { test, expect } from 'bun:test';\ntest('perm case', () => { expect(1).toBe(1); });\n");
writeRepoFile('src/permissions.ts', "export const p = 1;\n");
git('add', '.');
git('commit', '-q', '-m', 'base main');
const baseMain = git('rev-parse', 'HEAD');

// Create merge commits (each branched from baseMain so ^1 is baseMain)
const makePrCommit = (fn) => {
  git('checkout', '-q', '-B', 'tmp-pr', baseMain);
  fn();
  const sha = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  return sha;
};

const shaSafe = makePrCommit(() => commitFile('src/safe-fix.test.ts', "import { test, expect } from 'bun:test';\ntest('safe case', () => { const ready = true; expect(1).toBe(1); });\n", 'safe test fix'));
const shaProduct = makePrCommit(() => commitFile('src/product.ts', "export const x = 2;\n", 'product change'));
const shaDeletedFile = makePrCommit(() => { git('rm', '-q', 'src/victim.test.ts'); git('commit', '-q', '-m', 'delete test file'); });
const shaRemovedTitle = makePrCommit(() => commitFile('src/rm-title.test.ts', "import { test, expect } from 'bun:test';\ntest('keep me', () => { expect(1).toBe(1); });\n", 'remove title'));
const shaSkipMarker = makePrCommit(() => commitFile('src/skip-marker.test.ts', "import { test, expect } from 'bun:test';\ntest.skip('skip case', () => { expect(1).toBe(1); });\n", 'add skip'));
const shaTimeoutInc = makePrCommit(() => commitFile('src/timeout-inc.test.ts', "import { test, expect } from 'bun:test';\ntest('timeout case', () => { expect(1).toBe(1); }, 30000);\n", 'increase timeout'));
const shaFewerChecks = makePrCommit(() => commitFile('src/fewer-checks.test.ts', "import { test, expect } from 'bun:test';\ntest('checks case', () => { expect(1).toBe(1); });\n", 'fewer checks'));
const shaExpectChanged = makePrCommit(() => commitFile('src/expect-changed.test.ts', "import { test, expect } from 'bun:test';\ntest('expect case', () => { expect(1).toBe(2); });\n", 'change expected value'));
const shaPermFile = makePrCommit(() => commitFile('src/permissions.ts', "export const p = 2;\n", 'change permissions'));

// Advance main to include all commits so main is ancestor of origin/main
const main = git('rev-parse', 'HEAD');
git('update-ref', 'refs/remotes/origin/main', main);

const contract = {
  contract: 'goal-contract@1',
  sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'test passes', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/FAULT-GONE-WITHOUT-A-REPAIR', status: 'exists' } }],
  edges: [],
  universe: [{ id: 'U1', event: 'test failed on main', universe: 'ops-synthetic', proof: { kind: 'sim', ref: 'supervisors/FAULT-GONE-WITHOUT-A-REPAIR', status: 'exists' } }],
  fault_without_edge: 'no edge',
};

const id = k => 'FU-MAIN-AABBCCDD000000' + String(k).padStart(2, '0');
const cells = [
  { k: 0, title: 'MOVED-OK', body: 'src/old-moved.test.ts > suite > moved case' },
  { k: 1, title: 'MOVED-AMBIG', body: 'src/old-dup.test.ts > suite > dup case' },
  { k: 2, title: 'MOVED-NONE', body: 'src/old-missing.test.ts > suite > missing case' },
  { k: 3, title: 'CLOSED-PR', body: 'src/closed-pr.test.ts > closed case', pr: 101 },
  { k: 4, title: 'OPEN-PR', body: 'src/open-pr.test.ts > open case', pr: 102 },
  { k: 5, title: 'UNREADABLE-PR', body: 'src/unreadable-pr.test.ts > unreadable case', pr: 103 },
  { k: 6, title: 'SAFE-TESTS-ONLY', body: 'src/safe-fix.test.ts > safe case', pr: 201 },
  { k: 7, title: 'NON-TEST-PR', body: 'src/product-fix.test.ts > product case', pr: 202 },
  { k: 8, title: 'GONE-FILE', body: 'src/del-target.test.ts > del target', pr: 203 },
  { k: 9, title: 'REMOVED-TITLE', body: 'src/rm-title.test.ts > keep me', pr: 204 },
  { k: 10, title: 'ADDED-SKIP', body: 'src/skip-marker.test.ts > skip case', pr: 205 },
  { k: 11, title: 'INCREASED-TIMEOUT', body: 'src/timeout-inc.test.ts > timeout case', pr: 206 },
  { k: 12, title: 'FEWER-CHECKS', body: 'src/fewer-checks.test.ts > checks case', pr: 207 },
  { k: 13, title: 'EXPECT-CHANGED', body: 'src/expect-changed.test.ts > expect case', pr: 208 },
  { k: 14, title: 'SENSITIVE-TITLE money', body: 'src/billing-fix.test.ts > billing case' },
  { k: 15, title: 'SENSITIVE-TEST', body: 'src/secret-test.test.ts > token leak case' },
  { k: 16, title: 'SENSITIVE-FILE', body: 'src/perm-file.test.ts > perm case', pr: 209 },
];

for (const c of cells) {
  addItem(V, { id: id(c.k), title: c.title, doneCriterion: 'it passes', body: c.body + '\nOriginal record: eln fail show X', contract });
  if (c.pr) setItem(V, id(c.k), { evidence: 'PR #' + c.pr }, 'OP');
}

const prMap = {
  101: { state: 'CLOSED', mergeCommit: null },
  102: { state: 'OPEN', mergeCommit: null },
  103: null,
  201: { state: 'MERGED', mergeCommit: shaSafe },
  202: { state: 'MERGED', mergeCommit: shaProduct },
  203: { state: 'MERGED', mergeCommit: shaDeletedFile },
  204: { state: 'MERGED', mergeCommit: shaRemovedTitle },
  205: { state: 'MERGED', mergeCommit: shaSkipMarker },
  206: { state: 'MERGED', mergeCommit: shaTimeoutInc },
  207: { state: 'MERGED', mergeCommit: shaFewerChecks },
  208: { state: 'MERGED', mergeCommit: shaExpectChanged },
  209: { state: 'MERGED', mergeCommit: shaPermFile },
};

const rline = (file, testKey) => [
  JSON.stringify({ file, main, host: 'srv-a', cases: { [testKey]: 'pass' } }),
  JSON.stringify({ file, main, host: 'srv-b', cases: { [testKey]: 'pass' } }),
];

const lines = [
  ...rline('src/new-moved.test.ts', 'src/new-moved.test.ts > suite > moved case'),
  ...rline('src/dup-a.test.ts', 'src/dup-a.test.ts > suite > dup case'),
  JSON.stringify({ file: 'src/old-missing.test.ts', main, host: 'srv-a', cases: { 'src/old-missing.test.ts > suite > missing case': null } }),
  JSON.stringify({ file: 'src/old-missing.test.ts', main, host: 'srv-b', cases: { 'src/old-missing.test.ts > suite > missing case': null } }),
  ...rline('src/closed-pr.test.ts', 'src/closed-pr.test.ts > closed case'),
  ...rline('src/open-pr.test.ts', 'src/open-pr.test.ts > open case'),
  ...rline('src/unreadable-pr.test.ts', 'src/unreadable-pr.test.ts > unreadable case'),
  ...rline('src/safe-fix.test.ts', 'src/safe-fix.test.ts > safe case'),
  ...rline('src/product-fix.test.ts', 'src/product-fix.test.ts > product case'),
  ...rline('src/del-target.test.ts', 'src/del-target.test.ts > del target'),
  ...rline('src/rm-title.test.ts', 'src/rm-title.test.ts > keep me'),
  ...rline('src/skip-marker.test.ts', 'src/skip-marker.test.ts > skip case'),
  ...rline('src/timeout-inc.test.ts', 'src/timeout-inc.test.ts > timeout case'),
  ...rline('src/fewer-checks.test.ts', 'src/fewer-checks.test.ts > checks case'),
  ...rline('src/expect-changed.test.ts', 'src/expect-changed.test.ts > expect case'),
  ...rline('src/billing-fix.test.ts', 'src/billing-fix.test.ts > billing case'),
  ...rline('src/secret-test.test.ts', 'src/secret-test.test.ts > token leak case'),
  ...rline('src/perm-file.test.ts', 'src/perm-file.test.ts > perm case'),
];

const readings = readTestReadings(lines.join('\n'));
const at = k => listChecklist(V).items.find(i => i.id === id(k));
const opts = { repo, dryRun: false, now: () => now, repairOf: () => undefined, readPr: pr => prMap[pr] };

// Dry run writes nothing
const dry = closeGoneFaults(V, readings, { ...opts, dryRun: true });
want('dry-run leaves moved/closed/tests-only yellow', dry.filter(r => r.closed).length === 3 && at(0).status === 'yellow' && at(3).status === 'yellow' && at(6).status === 'yellow', dry);

// Real run (without --read for cell 13)
const res1 = closeGoneFaults(V, readings, opts);
const why1 = k => res1.find(r => r.cell === id(k))?.why ?? 'missing';

want('moved test closes as done and names both files', at(0).status === 'done' && at(0).evidence.includes('src/old-moved.test.ts') && at(0).evidence.includes('src/new-moved.test.ts') && at(0).evidence.includes('not a green cell'), [at(0).status, at(0).evidence]);
want('ambiguous moved test stays yellow and names both files', at(1).status === 'yellow' && why1(1).includes('src/dup-a.test.ts') && why1(1).includes('src/dup-b.test.ts'), [at(1).status, why1(1)]);
want('missing moved test stays yellow and explains', at(2).status === 'yellow' && /no commit was found that took it away/.test(why1(2)), [at(2).status, why1(2)]);
want('closed unmerged PR closes as done, never green', at(3).status === 'done' && at(3).evidence.includes('#101 closed without landing'), [at(3).status, at(3).evidence]);
want('open PR stays yellow', at(4).status === 'yellow' && /#102 is still open/.test(why1(4)), [at(4).status, why1(4)]);
want('unreadable PR stays yellow', at(5).status === 'yellow' && /#103.*could not be read/.test(why1(5)), [at(5).status, why1(5)]);
want('safe tests-only PR closes as done', at(6).status === 'done' && at(6).evidence.includes('#201 landed tests-only'), [at(6).status, at(6).evidence]);
want('non-test merged PR stays yellow', at(7).status === 'yellow' && why1(7).includes('src/product.ts'), [at(7).status, why1(7)]);
want('deleted test file stays yellow and names file', at(8).status === 'yellow' && why1(8).includes('src/victim.test.ts'), [at(8).status, why1(8)]);
want('removed test title stays yellow and names title', at(9).status === 'yellow' && why1(9).includes('gone title'), [at(9).status, why1(9)]);
want('added skip marker stays yellow and names skip', at(10).status === 'yellow' && /skip/.test(why1(10)), [at(10).status, why1(10)]);
want('increased timeout stays yellow and names timeout', at(11).status === 'yellow' && /timeout/.test(why1(11)), [at(11).status, why1(11)]);
want('fewer checks stays yellow and names reduced checks', at(12).status === 'yellow' && /reduced checks/.test(why1(12)), [at(12).status, why1(12)]);
want('changed expected value refuses with read first and before/after lines', at(13).status === 'yellow' && why1(13).includes('read first') && why1(13).includes('-test(') && why1(13).includes('+test('), [at(13).status, why1(13)]);
want('sensitive title refused with a person reads it', at(14).status === 'yellow' && why1(14).includes('a person reads it'), [at(14).status, why1(14)]);
want('sensitive test refused with a person reads it', at(15).status === 'yellow' && why1(15).includes('a person reads it'), [at(15).status, why1(15)]);
want('sensitive changed file refused with a person reads it', at(16).status === 'yellow' && why1(16).includes('a person reads it'), [at(16).status, why1(16)]);

// Passing --read for a different cell does NOT close cell 13
const resWrongRead = closeGoneFaults(V, readings, { ...opts, read: [id(0)] });
want('wrong --read cell keeps cell 13 yellow', at(13).status === 'yellow' && resWrongRead.find(r => r.cell === id(13))?.why.includes('read first'), at(13).status);

// Passing --read for cell 13 closes cell 13 and records it in closing line
const resRightRead = closeGoneFaults(V, readings, { ...opts, read: [id(13)] });
want('right --read cell closes cell 13 and records --read in closing line', at(13).status === 'done' && at(13).evidence.includes('--read ' + id(13)) && resRightRead.find(r => r.cell === id(13))?.closed === true, [at(13).status, at(13).evidence]);

// Idempotency: running again does not re-close already-done cells
const resAgain = closeGoneFaults(V, readings, { ...opts, read: [id(13)] });
want('repeated run does not touch already-done cells', !resAgain.some(r => [id(0), id(3), id(6), id(13)].includes(r.cell)), resAgain);

console.log(failures.join('\u2028'));
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAULT-GONE-MOVED-CLOSED-OR-TESTS-ONLY',
    title: 'A failure that is gone closes its cell also when the test moved, the repair never landed, or the repair changed only tests',
    async run(ctx) {
      const r = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], {
        cwd: resolve(import.meta.dir, '../../../..'),
        encoding: 'utf8',
        timeout: 90_000,
        env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
      });
      ctx.recorder.event('fault-gone.sim', { status: r.status, seed: ctx.seed });
      const said = r.status === 0 ? r.stdout.trim() : `the door stopped: ${r.stderr.slice(-1500)}`;
      return said ? { ok: false, diff: said } : { ok: true };
    },
  },
];
