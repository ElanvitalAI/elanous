import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { judgeCell, type ReceiptFacts } from '../../../judge-butler/done-when.js';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import type { GitRun } from '../../../git-fs/smart-run.js';
import type { SimWorldScenario } from '../types.js';

const id = 'MAIN-RECEIPT-KEEPS-EVERY-PART';
const pr = 1527;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'main receipts prove every landed product part, test and assertion through the shipped judge',
  async run(ctx) {
    const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'sc-1527-git-'));
    const failures: string[] = [];
    const equal = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}; the landed receipt did not preserve this part`);
    };
    const git: GitRun = args => {
      const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 15_000, maxBuffer: 8 * 1024 * 1024 });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
    };
    let proofCalls = 0;
    const proofCache = new Map<string, ReturnType<GitRun>>();
    const proofGit: GitRun = args => { proofCalls++; const key = JSON.stringify(args); const hit = proofCache.get(key); if (hit) return hit; const value = git(args); proofCache.set(key, value); return value; };
    const run = (...args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(`fixture git ${args[0]} failed: ${r.stderr}`); return r.stdout.trim(); };
    const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
    const replace = (path: string, before: string, after: string) => put(path, readFileSync(join(root, path), 'utf8').replace(before, after));
    const commit = (title: string, body = '') => { run('add', '.'); run('commit', '-qm', title, '-m', body); return run('rev-parse', 'HEAD'); };
    try {
      run('init', '-q'); run('config', 'user.name', 'SC-1527 scene'); run('config', 'user.email', 'scene@elanous.local');
      put('.gitignore', 'RES/\nreceipts/\n');
      put('src/part.ts', 'export const existing = 0;\n');
      put('src/second.ts', 'export const before = 0;\n');
      put('src/old.test.ts', "test('old', () => {\n  expect(0).toBe(0);\n});\n");
      const base = commit('base');
      put('src/part.ts', 'export const existing = 0;\nexport const part = 1;\n');
      put('src/second.ts', 'export const before = 0;\nexport const second = 2;\n');
      put('src/new.ts', 'export const added = 3;\n');
      put('src/part.test.ts', "test('part', () => {\n  expect(part).toBe(1);\n});\n");
      put('src/old.test.ts', "test('old', () => {\n  expect(0).toBe(0);\n  expect(second).toBe(2);\n});\n");
      put('src/multi.test.ts', "test(\n  'multiline',\n  () => { expect(part).toBe(1); });\n");
      const landing = commit(id, `칸: ${id}`);
      const files = ['src/part.ts', 'src/second.ts', 'src/new.ts', 'src/part.test.ts', 'src/old.test.ts', 'src/multi.test.ts'];
      const tests = ['src/part.test.ts', 'src/old.test.ts', 'src/multi.test.ts'];
      let branch = 0;
      const start = () => run('switch', '-qc', `case-${++branch}`, landing);
      const measure = (name: string, measuredOn: string, expected: string, options: {
        head?: string; merge?: string; tests?: string[]; servers?: string[]; title?: string; laterTitle?: string; laterBody?: string; files?: string[]; unreadable?: boolean;
      } = {}) => {
        const head = options.head ?? landing, merge = options.merge ?? head;
        const raw = { pr, head, measuredOn, servers: options.servers ?? ['alpha', 'beta'], tests: options.tests ?? tests, scenes: [`judge/${id}`],
          host: 'alpha', focused: options.tests ?? tests, status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'focused', exit: 0 }] };
        const dir = join(root, 'receipts', `${pr}-${head.slice(0, 12)}-alpha`);
        // Receipts are handwritten in the canonical location, independent of the trip being built elsewhere.
        const canonical = join(root, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-alpha`);
        mkdirSync(canonical, { recursive: true }); writeFileSync(join(canonical, 'receipt.json'), JSON.stringify(raw));
        const parsed = readPregateReceipt(canonical, { expectedPr: pr });
        equal(`E1/${name}/reader`, options.unreadable ? null : measuredOn, parsed?.measuredOn ?? null);
        if (!options.unreadable) equal(`C1/${name}/receipt-fields`, [raw.pr, raw.head, raw.measuredOn, raw.servers, raw.tests, raw.scenes], parsed ? [parsed.pr, parsed.head, parsed.measuredOn, parsed.servers, parsed.tests, parsed.scenes] : null);
        // Also exercise the judge's own boundary for a malformed host list supplied by a receipt dependency.
        const receipt: ReceiptFacts = { ...(parsed ?? raw), dir, focusedFiles: raw.focused.length, focused: { exit: 0 }, focusedExit: 0, focusedList: raw.focused };
        const merged = new Map([[pr, merge]]);
        if (measuredOn !== merge && measuredOn !== base) merged.set(pr + 1, measuredOn);
        const deps: CollectorDeps = { merged, landedHead: () => head, mainReceiptGit: proofGit,
          prMeta: n => ({ head: n === pr ? head : measuredOn, files: options.files ?? files,
            title: n === pr ? id : options.laterTitle ?? id, body: n === pr ? `칸: ${id}` : options.laterBody ?? `칸: ${id}` }),
          cells: [{ id, title: options.title ?? id }], receipt: () => receipt, security: () => [], securityPostLand: () => true };
        const readsBefore = proofCalls;
        const facts = collectPrFacts([pr], deps);
        if (/servers|security-path|excluded-cell/u.test(expected)) equal(`U1/${name}/no-main-read`, 0, proofCalls - readsBefore);
        const verdict = judgeCell({ id, title: options.title ?? id, status: 'yellow', evidence: `PR #${pr}` }, facts);
        const actual = verdict.kind === 'sign' ? 'accepted' : /main-receipt-[a-z-]+/u.exec(verdict.why)?.[0] ?? verdict.why;
        equal(`${expected === 'accepted' ? 'C1' : 'E1'}/${name}`, expected, actual);
        equal(`U1/${name}/shipped-judge`, expected === 'accepted' ? 'sign' : 'missing', verdict.kind);
        equal(`U1/${name}/git-identity`, /servers|security-path|excluded-cell/u.test(expected) ? null : [pr, head, merge, measuredOn], (() => { const p = facts.get(pr)?.mainReceiptProof; return p ? [p.pr, p.head, p.landing, p.measuredOn] : null; })());
        ctx.recorder.event('judge.main-receipt', { name, expected, actual, verdict: verdict.kind, measuredOn, landing: merge });
      };
      const schema = { pr, head: landing, measuredOn: landing, servers: ['alpha', 'beta'], tests, scenes: [`judge/${id}`] };
      const schemaDir = join(root, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${landing.slice(0, 12)}-alpha`);
      mkdirSync(schemaDir, { recursive: true });
      for (const [fault, patch] of [
        ['missing-pr', { pr: undefined }], ['fractional-pr', { pr: 1.5 }], ['short-head', { head: landing.slice(0, 12) }],
        ['short-main', { measuredOn: landing.slice(0, 12) }], ['empty-alpha', { servers: ['', 'beta'] }], ['empty-beta', { servers: ['alpha', ' '] }],
        ['same-host-spelling', { servers: ['alpha', ' ALPHA '] }],
      ] as const) {
        writeFileSync(join(schemaDir, 'receipt.json'), JSON.stringify({ ...schema, ...patch }));
        equal(`E1/schema-${fault}`, null, readPregateReceipt(schemaDir));
      }
      writeFileSync(join(schemaDir, 'receipt.json'), JSON.stringify({ head: 'abcd' }));
      equal('C1/legacy-receipt-unchanged', 'abcd', readPregateReceipt(schemaDir)?.head);
      start(); put('notes.txt', 'a later landed PR overtook the original\n');
      const overtaken = commit('later same cell', `칸: ${id}`);
      measure('overtaken-all-parts-kept', overtaken, 'accepted');
      run('switch', '-qc', 'merge-case', base); run('merge', '--no-ff', '-qm', 'land original PR', landing);
      const merge = run('rev-parse', 'HEAD'); put('notes.txt', 'later main measurement\n');
      measure('merge-commit-is-the-landing', commit(id), 'accepted', { head: landing, merge });
      measure('branch-head-is-not-the-landing', landing, 'main-receipt-landing-missing', { head: landing, merge });
      start(); replace('src/part.ts', 'part = 1', 'part = 7'); replace('src/part.test.ts', 'toBe(1)', 'toBe(7)');
      const replaced = commit('replacement', `칸: ${id}`);
      measure('same-cell-same-place-replacement', replaced, 'accepted');
      measure('other-cell-cannot-replace', replaced, 'main-receipt-assertion-lost', { laterTitle: 'OTHER-CELL', laterBody: '칸: OTHER-CELL' });
      measure('cell-prefix-cannot-replace', replaced, 'main-receipt-assertion-lost', { laterTitle: `${id}-EXTRA`, laterBody: '' });
      start(); replace('src/part.ts', 'part = 1', 'part = 7');
      measure('other-cell-product-replacement', commit('OTHER-CELL'), 'main-receipt-part-lost', { laterTitle: 'OTHER-CELL', laterBody: '' });
      start(); replace('src/part.ts', 'export const part = 1;\n', ''); commit('thin product'); replace('src/part.ts', 'existing = 0', 'existing = 9');
      measure('same-cell-other-place-cannot-replace', commit(id), 'main-receipt-part-lost');
      for (const [path, line] of [['src/part.ts', 'export const part = 1;\n'], ['src/second.ts', 'export const second = 2;\n']] as const) {
        start(); replace(path, line, ''); measure(`lost-part-${path}`, commit('thin a product file'), 'main-receipt-part-lost', { laterTitle: 'OTHER-CELL', laterBody: '' });
      }
      start(); rmSync(join(root, 'src/new.ts')); measure('deleted-added-product', commit('delete added product'), 'main-receipt-part-lost');
      for (const [path, assertion] of [['src/part.test.ts', '  expect(part).toBe(1);\n'], ['src/old.test.ts', '  expect(second).toBe(2);\n']] as const) {
        start(); replace(path, assertion, ''); measure(`removed-assertion-${path}`, commit('thin assertions'), 'main-receipt-assertion-lost');
      }
      start(); replace('src/part.test.ts', "test('part'", "test('other'"); measure('removed-test-name', commit('replace test name'), 'main-receipt-assertion-lost', { laterTitle: 'OTHER', laterBody: '' });
      start(); replace('src/multi.test.ts', "'multiline'", "'renamed'"); measure('removed-multiline-test-name', commit('OTHER'), 'main-receipt-assertion-lost', { laterTitle: 'OTHER', laterBody: '' });
      for (const path of tests) {
        start(); rmSync(join(root, path)); measure(`deleted-test-${path}`, commit('delete test'), 'main-receipt-test-deleted');
      }
      start(); run('revert', '--no-edit', landing); measure('revert', run('rev-parse', 'HEAD'), 'main-receipt-reverted');
      measure('landing-not-in-main', base, 'main-receipt-landing-missing');
      for (const path of tests) measure(`test-not-run-${path}`, overtaken, 'main-receipt-test-not-run', { tests: tests.filter(p => p !== path) });
      measure('one-server-alpha', overtaken, 'main-receipt-servers', { servers: ['alpha'], unreadable: true });
      measure('one-server-beta', overtaken, 'main-receipt-servers', { servers: ['beta'], unreadable: true });
      measure('duplicate-server', overtaken, 'main-receipt-servers', { servers: ['alpha', 'alpha'], unreadable: true });
      start(); put('src/auth/token.ts', 'export const token = 1;\n');
      const security = commit('security path', `칸: ${id}`);
      measure('security-path', security, 'main-receipt-security-path', { head: security, files: ['src/auth/token.ts'] });
      for (const title of ['money', 'deletion', 'customer']) measure(`excluded-${title}`, overtaken, 'main-receipt-excluded-cell', { title });
      start(); run('mv', 'src/new.ts', 'src/renamed.ts'); run('mv', 'src/part.test.ts', 'src/renamed.test.ts');
      measure('renamed-files', commit('rename retained files'), 'accepted', { tests: ['src/renamed.test.ts', 'src/old.test.ts', 'src/multi.test.ts'] });
      return failures.length ? { ok: false, diff: failures.join('\u2028'), reason: 'main receipt contract failed' } : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
