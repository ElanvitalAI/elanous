// PROMISE-KEPT-LAND-WEAKER-TESTS-WAIT — Weaker test PRs including @unittest.skip wait for exact-head ruling
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLiveReviewHold, loadReviewHoldPolicy, writeReviewWaiver } from '../../../land-graph/review-hold.js';
import { trainReviewVerdict } from '../../../land-graph/train/review-dispatch.js';
import { landWeakerTestsWaitScenario } from './land-weaker-tests-wait.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-LAND-WEAKER-TESTS-WAIT',
    title: 'Weaker test PRs including @unittest.skip wait for exact-head ruling',
    async run(ctx) {
      try {
        const root = ctx.universeRoot;
        const legacyRoot = join(root, 'legacy-land-weaker-tests-wait');
        mkdirSync(legacyRoot, { recursive: true });
        const legacyResult = await landWeakerTestsWaitScenario.run({ ...ctx, universeRoot: legacyRoot });
        assert.equal(legacyResult.ok, true, 'LAND-WEAKER-TESTS-WAIT baseline must remain green');

        const repo = join(root, 'repo');
        const state = join(root, 'state');
        const receipt = join(root, 'receipt');
        mkdirSync(repo, { recursive: true });
        mkdirSync(state, { recursive: true });
        mkdirSync(receipt, { recursive: true });

        const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
        git('init', '-q', '-b', 'main');
        git('config', 'user.name', 'Fixture');
        git('config', 'user.email', 'fixture@example.test');

        const pyFile = join(repo, 'test_sample.py');
        const pyOriginal = [
          'import unittest',
          '',
          'class SampleTest(unittest.TestCase):',
          '    def test_one(self):',
          '        self.assertEqual(1, 1)',
          '        self.assertEqual(2, 2)',
          '',
        ].join('\n');
        writeFileSync(pyFile, pyOriginal);
        git('add', '.');
        git('commit', '-qm', 'base python test');
        git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));

        // The weaker-test mark is measured here, not review supply: the scene states its own delegation window (the shipped one ended 2026-12-30).
        const policy = { ...loadReviewHoldPolicy(), absenceDelegation: { id: 'scene-window', grantedAt: new Date(Date.now() - 3_600_000).toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() } }; // not-policy: a window around the scene's own run
        const pr = 56999;
        const gate = (withRepo = true) =>
          createLiveReviewHold({
            stateRoot: state,
            configRoot: state,
            ...(withRepo ? { winRepo: repo } : {}),
            policy: () => policy,
            postLand: () => true,
            accept: () => true,
            carries: () => ({ same: false, unmeasured: false, reason: 'different' }),
          });

        const receiptFor = (head: string) => {
          const bytes = JSON.stringify({ pr, head, host: 'fixture', status: 'GREEN', security: { status: 'OK', candidates: [] } });
          writeFileSync(join(receipt, 'receipt.json'), bytes);
          writeFileSync(
            join(receipt, 'SUMMARY.json'),
            JSON.stringify({
              pr,
              head,
              host: 'fixture',
              status: 'GREEN',
              receipt: join(receipt, 'receipt.json'),
              receiptSha256: createHash('sha256').update(bytes).digest('hex'),
            }),
          );
        };

        const admit = (head: string, withRepo = true) =>
          gate(withRepo).admission({ number: pr, head, title: 'python tests', files: ['test_sample.py'] }, receipt, null);

        // U1 / C1: An otherwise unchanged Python test with an added @unittest.skip decorator must wait for an exact-head ruling.
        git('checkout', '-q', '--detach', 'origin/main');
        writeFileSync(pyFile, pyOriginal.replace('    def test_one(self):', "    @unittest.skip('wip')\n    def test_one(self):"));
        git('add', 'test_sample.py');
        git('commit', '-qm', 'add @unittest.skip');
        const pySkipHead = git('rev-parse', 'HEAD');
        receiptFor(pySkipHead);

        const pySkipResult = admit(pySkipHead);
        assert.equal(pySkipResult.admit, false);
        assert.match(pySkipResult.why, /added test skip/);
        assert.equal(
          trainReviewVerdict({
            admission: pySkipResult,
            terra: null,
            supplyEmpty: null,
            dispatch: () => ({ state: 'asked', line: 'asked' }),
            record: () => {},
          }).verdict,
          'none',
        );

        // C1: Fewer checks than before must wait without an exact-head ruling.
        git('checkout', '-q', '--detach', 'origin/main');
        writeFileSync(pyFile, pyOriginal.replace('        self.assertEqual(2, 2)\n', ''));
        git('add', 'test_sample.py');
        git('commit', '-qm', 'fewer checks');
        const fewerHead = git('rev-parse', 'HEAD');
        receiptFor(fewerHead);
        const fewerResult = admit(fewerHead);
        assert.equal(fewerResult.admit, false);
        assert.match(fewerResult.why, /fewer test checks/);

        // C1: Deleted test file must wait without an exact-head ruling.
        git('checkout', '-q', '--detach', 'origin/main');
        unlinkSync(pyFile);
        git('add', '-A');
        git('commit', '-qm', 'delete python test');
        const deletedHead = git('rev-parse', 'HEAD');
        receiptFor(deletedHead);
        const deletedResult = admit(deletedHead);
        assert.equal(deletedResult.admit, false);
        assert.match(deletedResult.why, /deleted test file/);

        // C1: Ruling for a different head does not admit pySkipHead; exact-head ruling admits pySkipHead.
        writeReviewWaiver(state, policy, {
          pr,
          head: deletedHead,
          by: 'DIRECTOR',
          via: 'tty',
          reason: `@${deletedHead.slice(0, 12)} TEST-DELETE-${pr}: accepted`,
        });
        assert.equal(admit(deletedHead).admit, true);
        receiptFor(pySkipHead);
        const pySkipBeforeExactRuling = admit(pySkipHead).admit;
        assert.equal(pySkipBeforeExactRuling, false);

        writeReviewWaiver(state, policy, {
          pr,
          head: pySkipHead,
          by: 'DIRECTOR',
          via: 'tty',
          reason: `@${pySkipHead.slice(0, 12)} TEST-DELETE-${pr}: accepted`,
        });
        assert.equal(admit(pySkipHead).admit, true);
        assert.deepEqual([deletedResult.admit, pySkipResult.admit, fewerResult.admit, pySkipBeforeExactRuling, admit(pySkipHead).admit], [false, false, false, false, true]);

        // Unreadable diff remains waiting, not clean.
        receiptFor(fewerHead);
        const unreadableResult = admit(fewerHead, false);
        assert.equal(unreadableResult.admit, false);
        assert.match(unreadableResult.why, /test diff unreadable/);

        ctx.recorder.event('promise-kept-land-weaker-tests-wait', {
          unittestSkip: true,
          fewerChecks: true,
          deletedTest: true,
          exactHeadRuling: true,
          unreadableWaits: true,
          legacySceneGreen: true,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? String(error) : String(error), 'promise-kept weaker tests failed');
      }
    },
  },
];
