import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createLiveReviewHold, loadReviewHoldPolicy, writeReviewWaiver } from '../../../land-graph/review-hold.js';
import { trainReviewVerdict } from '../../../land-graph/train/review-dispatch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scenario: SimWorldScenario = {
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
      const policy = loadReviewHoldPolicy();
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
      git('checkout', '-qb', 'dir-test', 'origin/main');
      writeFileSync(dirTestFile, "test.skip('one', () => {\n  expect(1).toBe(1);\n});\n");
      git('add', '-A'); git('commit', '-qm', 'weaken dir test'); const dirTestSkipHead = git('rev-parse', 'HEAD'); receiptFor(dirTestSkipHead);
      const dirTestResult = gate().admission({ number: pr, head: dirTestSkipHead, title: 'dir test', files: ['tests/foo.ts'] }, receipt, null);
      assert.equal(dirTestResult.admit, false); assert.match(dirTestResult.why, /added test skip/);
      unlinkSync(dirTestFile);
      git('add', '-A'); git('commit', '-qm', 'delete dir test'); const dirTestDelHead = git('rev-parse', 'HEAD'); receiptFor(dirTestDelHead);
      const dirTestDelResult = gate().admission({ number: pr, head: dirTestDelHead, title: 'delete dir test', files: ['tests/foo.ts'] }, receipt, null);
      assert.equal(dirTestDelResult.admit, false); assert.match(dirTestDelResult.why, /deleted test file/);
      ctx.recorder.event('weaker-tests-held', { deleted: true, skip: true, movedSkip: true, fewer: true, unreadable: true, missingRepo: true, exactHead: true, product: true, dirTest: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? String(error) : String(error), 'weaker test admission failed'); }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [scenario, { ...scenario, id: 'GOAL-LAND-REPAIR-51572-PROOF' }];
