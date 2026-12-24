// RECEIPT-CARRY-READS — does a GREEN still hold after main moved? The git repository is synthetic and shaped like #49906 (its test goes
// through the PR's own scene file to `fleet-pool.ts`, which #49934 changed); the carry door, the desk and the check program are real.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cheapChecks, cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, type PregateRatchet } from '../../../kit/gate-desk/live.js';
import { carryReceipt } from '../../../kit/receipt-carry/index.js';
import type { SimWorldScenario } from '../types.js';

export const POOL = 'src/fleet-pool.ts', TEST = 'src/decide.test.ts', POLICY = 'graphs/policies/pool.yaml';
const bunTest = (name: string, body: string) => `import {test,expect} from 'bun:test'; ${body} test('${name}', () => {`;
const PR: Record<string, string> = {
  'src/decide-proof.ts': "import { fits } from './fleet-pool.js'; export const placed = () => fits(100);",
  [TEST]: `${bunTest('placed', "import {placed} from './decide-proof.js';")} expect(placed()).toBe(true); });`,
  'src/part.ts': "export const part = 'pr';\n",
  'src/part.test.ts': `${bunTest('part', "import {part} from './part.js';")} expect(part).toContain('pr'); });`,
};

export function world(root: string) {
  const repo = join(root, 'repo');
  const { CLAUDECODE: _c, AGENT: _a, REPL_ID: _r, ...env } = process.env; // under these bun drops the failure summary the check reads
  const git = (...args: string[]) => { const r = Bun.spawnSync(['git', ...args], { cwd: repo, env }); assert.equal(r.exitCode, 0, `${args.join(' ')} ${r.stderr}`); return r.stdout.toString().trim(); };
  const commit = (files: Record<string, string>, at?: string) => {
    if (at) git('checkout', '-qf', '--detach', at);
    for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); }
    git('add', '-A'); git('commit', '-qm', 'step'); return git('rev-parse', 'HEAD');
  };
  mkdirSync(repo, { recursive: true });
  git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'sim@example.invalid');
  const base = commit({
    [POOL]: "import { free } from './host.js'; export const fits = (mb) => free() >= mb;", 'src/host.ts': 'export const free = () => 100;',
    'src/other.ts': 'export const other = 1;', [POLICY]: 'reserve: 0\n', 'src/part.ts': "export const part = 'main';\n",
    'scripts/ci-isolation-hardcode-gate.ts': "console.log('[isolation-gate] PASS');",
  });
  const head = commit(PR);
  const ask = (to: string, o: { head?: string; from?: string; old?: string } = {}) => carryReceipt({ repo, stateRoot: root, pr: 1, kind: 'cheap-check',
    oldHead: o.old ?? head, newHead: o.head ?? o.old ?? head, mainRange: { from: o.from ?? base, to } });
  const check = (to: string, only?: string, of = head) => {
    git('checkout', '-qf', '--detach', of); git('update-ref', 'refs/remotes/origin/main', to);
    const policy: PregateRatchet = { tests: [], timeoutSec: 60, perTestTimeoutSec: 60 }; // source: this scene's two small tests
    const r = Bun.spawnSync(['bun', '-e', cheapScript({ head: of, main: to, ...(only ? { only } : {}) }, policy)], { cwd: repo, env });
    assert.ok(r.stdout.length, r.stderr.toString());
    return (JSON.parse(r.stdout.toString().trim().split('\n').at(-1)!) as { failures: string[] }).failures;
  };
  return { repo, git, commit, base, head, ask, check };
}
/** What the desk queues for `main` when this head was GREEN on the base. */
function queued(w: ReturnType<typeof world>, root: string, main: string, stateRoot = root) {
  const store = liveDeskStore(root), kinds = loadJobKinds(), now = Date.parse('2026-12-22T00:00:00Z');
  const { job } = submit(store, kinds, { kind: 'cheap-check', by: 'land-train', params: { pr: '1', head: w.head, main: w.base, protocol: 'preland-importers-v1' } }, now);
  const receiptPath = join(root, 'green.json');
  writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, head: w.head, main: w.base, rc: 0, verdict: 'GREEN', failures: [] }));
  const at = new Date(now).toISOString(); store.write({ ...job, status: 'done', endedAt: at, updatedAt: at, result: { rc: 0, receiptPath, outTail: '' } } as typeof job);
  const asked = cheapChecks(store, kinds, main, [{ pr: 1, head: w.head }], now + 1000, { repo: w.repo, stateRoot, maxAgeMs: 3_600_000 });
  assert.equal(asked.verdict, 'unmeasured');
  return store.list('cheap-check-').find(j => j.params.main === main);
}
const scene = (id: string, title: string, body: (w: ReturnType<typeof world>, root: string) => void): SimWorldScenario => ({ id, title, async run(ctx) {
  const root = join(ctx.universeRoot, id); mkdirSync(root, { recursive: true });
  body(world(root), root); return { ok: true };
} });

export const simWorldScenarios: SimWorldScenario[] = [
  scene('RECEIPT-CARRY-READS-49906', 'Main changes a file the PR only imports: the GREEN is not carried, and running the one reached test finds the break', (w, root) => {
    const main = w.commit({ [POOL]: "import { free } from './host.js'; export const fits = (mb) => free() - 50 >= mb;" }, w.base);
    assert.deepEqual(w.check(w.base), []);
    const d = w.ask(main);
    assert.deepEqual([d.verdict, d.evidence.overlap, d.evidence.tests], ['rerun', [], [TEST]]);
    // the desk queues that one test, and it is red
    const only = queued(w, root, main)!.params.only;
    assert.equal(only, `ratchets ${TEST}`);
    assert.deepEqual(w.check(main, only), [`${TEST} > placed`]);
  }),
  scene('RECEIPT-CARRY-READS-STEPS', 'A file nothing reads carries, and so does one two steps away; a policy read by name and a name built at run time do not', w => {
    assert.equal(w.ask(w.commit({ 'src/other.ts': 'export const other = 2;' }, w.base)).verdict, 'carry');
    assert.equal(w.ask(w.commit({ 'src/host.ts': 'export const free = () => 101;' }, w.base)).verdict, 'carry');
    const main = w.commit({ [POLICY]: 'reserve: 50\n' }, w.base);
    assert.equal(w.ask(main).verdict, 'carry');
    for (const line of ["export const policy = 'pool.yaml';", 'export const load = (name) => import(`./${name}.js`);',
      "export const read = (dir, name) => readFileSync(join(dir, name), 'utf8');"]) {
      const old = w.commit({ 'src/decide-proof.ts': `${PR['src/decide-proof.ts']}\n${line}` }, w.head), d = w.ask(main, { old });
      assert.deepEqual([d.verdict, d.evidence.tests], ['rerun', [TEST]], line);
    }
    // a file named to its end is not a built name
    const named = w.commit({ 'src/decide-proof.ts': `${PR['src/decide-proof.ts']}\nexport const read = (dir) => readFileSync(join(dir, 'other.yaml'), 'utf8');` }, w.head);
    assert.equal(w.ask(main, { old: named }).verdict, 'carry');
  }),
  scene('RECEIPT-CARRY-READS-BACKTICK', 'A test in another folder that imports the PR file in backticks is found, and reruns when main changes what it reads', w => {
    // a test in another folder that names the PR's file in backticks without an extension (only the closing backtick finds it), and reads the changed file itself
    const far = 'test/far.test.ts', old = w.commit({ [far]: 'const { placed } = await import(`../src/decide-proof`); const host = await import(`../src/host.js`);' }, w.base);
    const head = w.commit(PR, old), moved = w.commit({ 'src/host.ts': 'export const free = () => 101;' }, old);
    const d = w.ask(moved, { old: head, from: old });
    assert.deepEqual([d.verdict, d.evidence.tests], ['rerun', [far]]);
  }),
  scene('RECEIPT-CARRY-READS-EVERYTHING', 'A gate PR whose import main changed, and a decision that could not be recorded, run everything: no list, no short job', (w, root) => {
    const main = w.commit({ [POOL]: "import { free } from './host.js'; export const fits = (mb) => free() - 50 >= mb;" }, w.base);
    const gate = w.commit({ 'src/land-graph/gate.ts': "export { fits } from '../fleet-pool.js';", 'src/land-graph/gate.test.ts': "import './gate.js'; import '../fleet-pool.js';" }, w.base);
    const gated = w.ask(main, { old: gate });
    assert.deepEqual([gated.verdict, gated.evidence.overlap, gated.evidence.tests], ['rerun', [], undefined]);
    assert.deepEqual(w.ask(main).evidence.tests, [TEST]);
    const dir = join(root, 'full'); mkdirSync(dir); writeFileSync(join(dir, 'land-graph'), 'not a folder');
    const d = carryReceipt({ repo: w.repo, stateRoot: dir, pr: 1, kind: 'cheap-check', oldHead: w.head, newHead: w.head, mainRange: { from: w.base, to: main } });
    assert.deepEqual([d.verdict, d.why, d.evidence.tests], ['rerun', 'carry audit unavailable', undefined]);
    const job = queued(w, root, main, dir);
    assert.deepEqual([job?.status, job?.params.head, job?.params.only], ['queued', w.head, undefined]);
  }),
  scene('RECEIPT-CARRY-READS-MERGED-HEAD', 'A new head that only merged main keeps the GREEN', w => {
    const main = w.commit({ 'src/other.ts': 'export const other = 2;' }, w.base);
    w.git('checkout', '-qf', '--detach', w.head); w.git('merge', '-q', '--no-edit', main);
    const head = w.git('rev-parse', 'HEAD');
    assert.notEqual(head, w.head);
    assert.equal(w.ask(main, { old: w.head, head }).verdict, 'carry');
  }),
  scene('RECEIPT-CARRY-READS-RESOLVED-HEAD', 'A head whose conflict was resolved runs the tests of the resolved file; a changed policy or gate file runs everything', w => {
    const main = w.commit({ 'src/part.ts': "export const part = 'main 2';\n" }, w.base);
    const merge = (at: string, files: Record<string, string>) => {
      w.git('checkout', '-qf', '--detach', at); Bun.spawnSync(['git', 'merge', '-q', '--no-edit', main], { cwd: w.repo });
      return w.commit(files);
    };
    const d = w.ask(main, { old: w.head, head: merge(w.head, { 'src/part.ts': "export const part = 'main 2 + pr';\n" }) });
    assert.deepEqual([d.verdict, d.evidence.tests], ['rerun', ['src/part.test.ts']], d.why);
    const everything = w.ask(main, { old: w.head, head: merge(w.head, { 'src/part.ts': "export const part = 'main 2 + pr';\n", [POLICY]: 'reserve: 1\n' }) });
    assert.deepEqual([everything.verdict, everything.evidence.tests], ['rerun', undefined]);
    const gate = w.commit({ 'src/land-graph/gate.ts': 'export {};\n' }, w.head);
    const gated = w.ask(main, { old: gate, head: merge(gate, { 'src/part.ts': "export const part = 'main 2 + pr';\n" }) });
    assert.deepEqual([gated.verdict, gated.evidence.tests], ['rerun', undefined]);
    // a conflict nobody resolved is not measured by a few tests
    const conflicted = w.ask(main);
    assert.deepEqual([conflicted.verdict, conflicted.evidence.tests], ['rerun', undefined]);
  }),
];
