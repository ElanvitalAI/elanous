import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { join } from 'node:path';
import { acceptReviewRecord, resourceFacts } from '../../../kit/resource-facts/index.js';
import { recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { liveReviewIo, readLandReviewLive } from '../../../kit/stage-ledger/review-live.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold } from '../../../land-graph/review-hold.js';
import { simWorldScenarios as existing } from './CLEAN-UP-YIELDS-TO-THE-INSTALL.js';
import type { SimWorldScenario } from '../types.js';

function runFocusedCleanupTest(testTmp: string, cwd: string): void {
  mkdirSync(testTmp, { recursive: true });
  try {
    const test = spawnSync(process.execPath, ['test', resolve(import.meta.dir, 'CLEAN-UP-YIELDS-TO-THE-INSTALL.test.ts')], {
      cwd, env: { ...process.env, TMPDIR: testTmp, TMP: testTmp, TEMP: testTmp }, encoding: 'utf8', timeout: 120_000,
    });
    assert.equal(test.status, 0, `cleanup focused test failed: ${test.error ?? ''}\n${test.stdout}\n${test.stderr}`);
  } finally { rmSync(testTmp, { recursive: true, force: true }); }
}

function runFocusedCleanupTestObserved(testTmp: string, cwd: string): { status: number | null; stdout: string; stderr: string } {
  mkdirSync(testTmp, { recursive: true });
  try {
    const test = spawnSync(process.execPath, ['test', resolve(import.meta.dir, 'CLEAN-UP-YIELDS-TO-THE-INSTALL.test.ts')], {
      cwd, env: { ...process.env, TMPDIR: testTmp, TMP: testTmp, TEMP: testTmp }, encoding: 'utf8', timeout: 120_000,
    });
    return { status: test.status, stdout: test.stdout, stderr: test.stderr };
  } finally { rmSync(testTmp, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57322-PROOF',
  title: 'Cleanup recovery and landing reads the repaired head review',
  async run(ctx) {
    // The merge commit is the authoritative record of #57322's added assertions.
    const testSource = readFileSync(resolve(import.meta.dir, '../../../cli/self-update.test.ts'), 'utf8');
    const baselineCommit = 'b12872dfabfdc5684fa01f30e2c890be1c15f7dc';
    const baseline = spawnSync('git', ['show', `${baselineCommit}:src/cli/self-update.test.ts`], { encoding: 'utf8' });
    assert.equal(baseline.status, 0, `#57322 assertion baseline unavailable: ${baseline.stderr || baseline.error || ''}`);
    const originalTest = `  test('does not delete interrupted deletion folders when the daemon version is unknown', () => {
    const root = mkdtempSync(join(tmpdir(), 'elanous-prune-interrupted-'));
    const interrupted = join(root, '.deleting-old-copy');
    mkdirSync(interrupted);
    try {
      const outcome = defaultPruneVersions({ current: 'missing', daemonSha: '', keep: 1 }, root);
      expect(outcome.removed).toEqual([]);
      expect(existsSync(interrupted)).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });`;
    assert.ok(baseline.stdout.includes(originalTest), '#57322 baseline assertion missing');
    assert.ok(testSource.includes(originalTest), '#57322 original test changed');
    assert.equal(testSource.match(/test\('does not delete interrupted deletion folders when the daemon version is unknown'/g)?.length, 1,
      '#57322 original assertion duplicated');
    const testTmp = join(ctx.universeRoot, 'cleanup-test-tmp');
    const failureRoot = join(ctx.universeRoot, 'cleanup-test-failure');
    const failedTmp = join(failureRoot, 'cleanup-test-tmp');
    mkdirSync(failureRoot, { recursive: true });
    try {
      // Force the real child test to fail using a nonexistent working directory.
      // Only the event is synthetic; the child command and failure check are shared.
      assert.throws(() => runFocusedCleanupTest(failedTmp, join(failureRoot, 'missing')), /cleanup focused test failed/);
      assert.equal(existsSync(failedTmp), false);
      runFocusedCleanupTest(join(failureRoot, 'retry-test-tmp'), failureRoot);
      const retry = await existing[0]!.run({ ...ctx, universeRoot: failureRoot });
      assert.equal(retry.ok, true, JSON.stringify(retry));
    } finally { rmSync(failureRoot, { recursive: true, force: true }); }
    const focused = runFocusedCleanupTestObserved(testTmp, ctx.universeRoot);
    assert.equal(focused.status, 0, `C1 focused test failed: ${focused.stderr || focused.stdout}`);
    assert.match(`${focused.stdout}\n${focused.stderr}`, /3 pass\s+0 fail/, 'C1 focused test did not report all assertions passing');
    const cleanup = await existing[0]!.run(ctx);
    assert.equal(cleanup.ok, true, JSON.stringify(cleanup));
    const root = join(ctx.universeRoot, 'landing-57322');
    const receiptDir = join(root, 'receipt');
    mkdirSync(receiptDir, { recursive: true });
    const head = '11223344556677889900aabbccddeeff00112233';
    const oldHead = 'aabbccddeeff0011223344556677889900112233';
    const pr: PrInfo = { number: 57322, head, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair cleanup', author: 'fixture', files: ['src/cli/self-update.ts'] };
    const receipt = JSON.stringify({ pr: 57322, head, host: 'simhost', status: 'GREEN', security: { status: 'OK', candidates: [] } });
    writeFileSync(join(receiptDir, 'receipt.json'), receipt);
    writeFileSync(join(receiptDir, 'SUMMARY.json'), JSON.stringify({ pr: 57322, head, host: 'simhost', status: 'GREEN',
      receipt: join(receiptDir, 'receipt.json'), receiptSha256: createHash('sha256').update(receipt).digest('hex') }));
    const io = liveReviewIo(root);
    assert.ok(io);
    const model = resourceFacts().review.primary;
    for (const [reviewHead, verdict] of [[oldHead, 'fail'], [head, 'warn']] as const) {
      assert.equal(requestReview(io, { pr: 57322, head: reviewHead, actor: 'REVIEW-LOOP', via: 'review-loop' }).ok, true);
      assert.equal(recordReviewResult(io, { pr: 57322, head: reviewHead, actor: 'REVIEW-LOOP', via: 'review-loop',
        reviewer: model, model, reviewed: true, verdict, must: verdict === 'fail' ? ['cleanup remains broken'] : [], securityFindings: [] }).ok, true);
    }
    assert.deepEqual(readLandReviewLive(root, 57322, head), { verdict: 'warn', securityFindings: [] });
    assert.notEqual(readLandReviewLive(root, 57322, head)?.verdict, 'fail', 'repaired head review must not fail');
    assert.equal(readLandReviewLive(root, 57322, 'f'.repeat(40)), null);
    const hold = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: r => acceptReviewRecord(r).ok,
      carries: () => ({ same: false, unmeasured: false, reason: 'different-head' }) });
    const reads: Array<{ pr: number; head: string; admit: boolean; via?: string }> = [];
    const landed: Array<{ pr: number; head: string }> = [];
    const deps: LandDeps = {
      now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: root, mode: 'live', slots: 1, synthetic: true,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (n, h) => n === 57322 && h === head ? { dir: receiptDir, head: h, host: 'simhost', focused: ['cleanup.test.ts'], rawDir: '', focusedExit: 0 } : null,
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      reviewHold: (p, r) => { const result = hold.admission(p, r?.dir ?? null, null); reads.push({ pr: p.number, head: p.head, admit: result.admit, ...(result.admit ? { via: result.via } : {}) }); return result; },
      staleRevert: () => ({ ok: true }), land: async p => { landed.push({ pr: p.number, head: p.head }); return { rc: 0, text: '' }; },
      post: () => {}, record: () => {},
    };
    const result = await tickLand(deps);
    assert.equal(result.error, undefined);
    assert.deepEqual(reads.find(r => r.pr === 57322 && r.head === head), { pr: 57322, head: '11223344556677889900aabbccddeeff00112233', admit: true, via: 'clear' });
    assert.equal(result.decisions.find(d => d.pr === 57322)?.action, 'land');
    assert.deepEqual(landed, [{ pr: 57322, head: '11223344556677889900aabbccddeeff00112233' }]);
    ctx.recorder.event('land.repair.57322', { head, review: 'warn', action: 'land' });
    return { ok: true };
  },
}];
