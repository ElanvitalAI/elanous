import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { createLiveReviewHold, expectChanges, loadReviewHoldPolicy, writeReviewWaiver } from '../../../land-graph/review-hold.js';
import { trainReviewVerdict } from '../../../land-graph/train/review-dispatch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const landWeakerTestsWaitScenario: SimWorldScenario = {
  id: 'LAND-WEAKER-TESTS-WAIT',
  title: 'Weaker test changes wait for an exact-head ruling',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const repo = join(root, 'repo'); const state = join(root, 'state'); const receipt = join(root, 'receipt');
      mkdirSync(repo, { recursive: true }); mkdirSync(state, { recursive: true }); mkdirSync(receipt, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.test');
      const file = join(repo, 'sample.test.ts');
      const original = "test('one', () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n});\ntest.skip('two', () => {});\n";
      const dirTestDir = join(repo, 'tests'); mkdirSync(dirTestDir, { recursive: true });
      const dirTestFile = join(dirTestDir, 'foo.ts');
      writeFileSync(file, original);
      writeFileSync(dirTestFile, "test('one', () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n});\n");
      git('add', '.'); git('commit', '-qm', 'base');
      git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
      // This scene measures the weaker-test mark, not review supply. The shipped absence delegation ended 2026-12-30 00:00 KST; from
      // then on every PR also waits for a clearing review. The scene states its own window so the answer does not follow the wall clock.
      const shipped = loadReviewHoldPolicy();
      const inForce = { id: 'scene-window', grantedAt: new Date(Date.now() - 3_600_000).toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }; // not-policy: a window around the scene's own run
      const policy = { ...shipped, absenceDelegation: inForce };
      const gate = (withRepo = true) => createLiveReviewHold({ stateRoot: state, configRoot: state, ...(withRepo ? { winRepo: repo } : {}), policy: () => policy,
        postLand: () => true, accept: () => true, carries: () => ({ same: false, unmeasured: false, reason: 'different' }) });
      const pr = 12345;
      const admission = (head: string) => gate().admission({ number: pr, head, title: 'tests', files: ['sample.test.ts'] }, receipt, null);
      const commit = (content: string | null) => {
        if (content === null) unlinkSync(file); else writeFileSync(file, content);
        git('add', '-A'); git('commit', '-qm', 'change'); return git('rev-parse', 'HEAD');
      };
      // Independently literal green receipt: passing tests do not bypass the admission gate.
      const receiptFor = (head: string) => {
        const bytes = JSON.stringify({ pr, head, host: 'fixture', status: 'GREEN', security: { status: 'OK', candidates: [] } });
        writeFileSync(join(receipt, 'receipt.json'), bytes);
        writeFileSync(join(receipt, 'SUMMARY.json'), JSON.stringify({ pr, head, host: 'fixture', status: 'GREEN', receipt: join(receipt, 'receipt.json'), receiptSha256: createHash('sha256').update(bytes).digest('hex') }));
      };
      const deleted = commit(null); receiptFor(deleted);
      let result = admission(deleted); assert.equal(result.admit, false); assert.match(result.why, /deleted test file/);
      assert.equal(trainReviewVerdict({ admission: result, terra: null, supplyEmpty: null, dispatch: () => ({ state: 'asked', line: 'asked' }), record: () => {} }).verdict, 'none');
      assert.equal(admission(deleted).admit, false);
      writeReviewWaiver(state, policy, { pr, head: deleted, by: 'DIRECTOR', via: 'tty', reason: `@${deleted.slice(0, 12)} TEST-DELETE-${pr}: accepted` });
      assert.equal(admission(deleted).admit, true);
      // Outside a delegation the same ruling clears the weaker-test mark, and the PR then waits only for a clearing review.
      const expired = createLiveReviewHold({ stateRoot: state, configRoot: state, winRepo: repo, policy: () => ({ ...shipped, absenceDelegation: { ...inForce, expiresAt: inForce.grantedAt } }),
        postLand: () => true, accept: () => true, carries: () => ({ same: false, unmeasured: false, reason: 'different' }) }).admission({ number: pr, head: deleted, title: 'tests', files: ['sample.test.ts'] }, receipt, null);
      assert.equal(expired.admit, false); assert.equal(expired.cls, 'review-required'); assert.doesNotMatch(expired.why, /deleted test file/);
      const skip = commit(original.replace("test('one'", "test.skip('one'")); receiptFor(skip);
      result = admission(skip); assert.equal(result.admit, false); assert.match(result.why, /added test skip/);
      const fewer = commit(original.replace('  expect(2).toBe(2);\n', '')); receiptFor(fewer);
      result = admission(fewer); assert.equal(result.admit, false); assert.match(result.why, /fewer test checks/);
      const moved = commit(original.replace("test('one'", "test.skip('one'").replace("test.skip('two'", "test('two'")); receiptFor(moved);
      result = admission(moved); assert.equal(result.admit, false); assert.match(result.why, /added test skip/);
      result = gate(false).admission({ number: pr, head: moved, title: 'tests', files: ['sample.test.ts'] }, receipt, null);
      assert.equal(result.admit, false); assert.match(result.why, /test diff unreadable/);
      const unknownHead = 'f'.repeat(40); receiptFor(unknownHead);
      const unknown = admission(unknownHead); assert.equal(unknown.admit, false); assert.match(unknown.why, /test diff unreadable/);
      writeReviewWaiver(state, policy, { pr, head: unknownHead, by: 'DIRECTOR', via: 'tty', reason: `@${unknownHead.slice(0, 12)} TEST-DELETE-${pr}: accepted` });
      assert.equal(admission(unknownHead).admit, true);
      const product = join(repo, 'src', 'tests'); mkdirSync(product, { recursive: true });
      writeFileSync(join(product, 'service.ts'), "export const example = 'test.skip(';\n");
      git('add', '-A'); git('commit', '-qm', 'product'); const productHead = git('rev-parse', 'HEAD'); receiptFor(productHead);
      assert.equal(gate().admission({ number: pr, head: productHead, title: 'product', files: ['src/tests/service.ts'] }, receipt, null).admit, true);
      // LESS-TESTS-MEANS-FEWER-CHECKS: the same change beside a file of the product, and in a scene of the simulator.
      const beside = (path: string, text: string) => {
        git('checkout', '-q', '--detach', 'origin/main'); mkdirSync(join(repo, 'src/ux-sim'), { recursive: true }); mkdirSync(product, { recursive: true });
        writeFileSync(join(product, 'service.ts'), `export const example = '${text.length}';\n`); writeFileSync(join(repo, path), text);
        git('add', '-A'); git('commit', '-qm', 'beside'); const head = git('rev-parse', 'HEAD'); receiptFor(head);
        const r = gate().admission({ number: pr, head, title: 'product', files: ['src/tests/service.ts', path] }, receipt, null); return r.admit ? 'admitted' : r.why.replace(/^LAND-WEAKER-TESTS-WAIT: | —.*$/g, '');
      };
      const scene = 'src/ux-sim/scene.ts', checks = 'assert.equal(a, 1);\nassert.equal(b, 2);\n';
      git('checkout', '-q', '--detach', 'origin/main'); mkdirSync(join(repo, 'src/ux-sim'), { recursive: true }); writeFileSync(join(repo, scene), checks);
      git('add', '-A'); git('commit', '-qm', 'scene on main'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      assert.deepEqual([beside('sample.test.ts', original.replace('  expect(2).toBe(2);\n', '')), beside('sample.test.ts', original.replace('toBe(2)', 'toEqual(2)')), beside('sample.test.ts', original.replace('toBe(2)', 'toBeTruthy()')),
        beside(scene, 'assert.equal(a, 1);\n'), beside(scene, 'assert.deepEqual([a, b], [1, 2]);\nassert.equal(b, 2);\n'), beside(scene, checks.replace('assert.equal(b, 2)', 'assert.ok(b)'))],
      ['fewer test checks', 'admitted', 'looser test checks', 'fewer test checks', 'admitted', 'looser test checks']);
      const expected = 'src/ux-sim/worlds/expect/land/ONE.json'; mkdirSync(join(repo, expected, '..'), { recursive: true }); writeFileSync(join(repo, expected), '{\n  "expect": "green",\n  "count": 5\n}\n');
      git('add', '-A'); git('commit', '-qm', 'expected on main'); const base = git('rev-parse', 'HEAD'); writeFileSync(join(repo, expected), '{\n  "expect": "green",\n  "count": 3\n}\n'); git('commit', '-qam', 'fewer');
      assert.deepEqual(expectChanges(gitAt(repo), git('rev-parse', 'HEAD'), base), [expected]);
      git('checkout', '-qb', 'dir-test', 'origin/main');
      writeFileSync(dirTestFile, "test.skip('one', () => {\n  expect(1).toBe(1);\n});\n");
      git('add', '-A'); git('commit', '-qm', 'weaken dir test'); const dirTestSkipHead = git('rev-parse', 'HEAD'); receiptFor(dirTestSkipHead);
      const dirTestResult = gate().admission({ number: pr, head: dirTestSkipHead, title: 'dir test', files: ['tests/foo.ts'] }, receipt, null);
      assert.equal(dirTestResult.admit, false); assert.match(dirTestResult.why, /added test skip/);
      unlinkSync(dirTestFile);
      git('add', '-A'); git('commit', '-qm', 'delete dir test'); const dirTestDelHead = git('rev-parse', 'HEAD'); receiptFor(dirTestDelHead);
      const dirTestDelResult = gate().admission({ number: pr, head: dirTestDelHead, title: 'delete dir test', files: ['tests/foo.ts'] }, receipt, null);
      assert.equal(dirTestDelResult.admit, false); assert.match(dirTestDelResult.why, /deleted test file/);
      git('checkout', '-q', '--detach', 'origin/main');
      const pyTestFile = join(repo, 'test_sample.py');
      writeFileSync(pyTestFile, "import unittest\nclass SampleTest(unittest.TestCase):\n    def test_ok(self):\n        self.assertEqual(1, 1)\n");
      git('add', 'test_sample.py'); git('commit', '-qm', 'py test on main'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      writeFileSync(pyTestFile, "import unittest\nclass SampleTest(unittest.TestCase):\n    @unittest.skip('wip')\n    def test_ok(self):\n        self.assertEqual(1, 1)\n");
      git('add', 'test_sample.py'); git('commit', '-qm', 'add unittest.skip'); const pySkipHead = git('rev-parse', 'HEAD'); receiptFor(pySkipHead);
      const pySkipResult = gate().admission({ number: pr, head: pySkipHead, title: 'py skip', files: ['test_sample.py'] }, receipt, null);
      assert.equal(pySkipResult.admit, false); assert.match(pySkipResult.why, /added test skip/);
      ctx.recorder.event('weaker-tests-held', { deleted: true, skip: true, unittestSkip: true, movedSkip: true, fewer: true, unreadable: true, missingRepo: true, exactHead: true, product: true, dirTest: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? String(error) : String(error), 'weaker test admission failed'); }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [landWeakerTestsWaitScenario, { ...landWeakerTestsWaitScenario, id: 'GOAL-LAND-REPAIR-51572-PROOF' }];
