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
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59273-PROOF',
  title: 'Preserve both supervisor proofs and land only with a current review',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const target = 'src/ux-sim/sim-world/supervisors/GOAL-LEAD-CONSOLIDATE-9-PROOF.test.ts';
    const git = (...args: string[]) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    assert.equal(git('merge-base', '--is-ancestor', 'dab7c4195e4adda708180f1ca596d7b1e83431c5', 'HEAD').status, 0);
    assert.equal(git('merge-base', '--is-ancestor', '8edfd721f96988af1e41523061237b0eeecda8bc', 'HEAD').status, 0);
    const source = readFileSync(resolve(repo, target), 'utf8');
    assert.ok(source.includes("for (const s of policy.signals) expect(councilTitles).toContain(elsLoopTabTitle(owners[s.domain]!));"));
    assert.ok(source.includes("if (guardianSignals.includes(s.id)) expect(owners[s.domain]).toBe('GUARDIAN');"));
    assert.ok(source.includes("for (const signal of policy.signals) expect(expectedTitles).toContain(elsLoopTabTitle(owners[signal.domain]!));"));
    const test = spawnSync(process.execPath, ['test', target], { cwd: repo, encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, TMPDIR: ctx.universeRoot, TMP: ctx.universeRoot, TEMP: ctx.universeRoot } });
    assert.equal(test.status, 0, `supervisor proof failed: ${test.error ?? ''}\n${test.stdout}\n${test.stderr}`);
    const root = join(ctx.universeRoot, 'landing-59273');
    const receiptDir = join(root, 'receipt');
    mkdirSync(receiptDir, { recursive: true });
    const head = '54aec008f9ecdaa2f0e3d01d278daf3a38dba5f8';
    const oldHead = 'aabbccddeeff0011223344556677889900112233';
    const pr: PrInfo = { number: 59273, head, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair cleanup', author: 'fixture', files: ['src/ux-sim/sim-world/supervisors/GOAL-LEAD-CONSOLIDATE-9-PROOF.test.ts'] };
    const receipt = JSON.stringify({ pr: 59273, head, host: 'simhost', status: 'GREEN', security: { status: 'OK', candidates: [] } });
    writeFileSync(join(receiptDir, 'receipt.json'), receipt);
    writeFileSync(join(receiptDir, 'SUMMARY.json'), JSON.stringify({ pr: 59273, head, host: 'simhost', status: 'GREEN',
      receipt: join(receiptDir, 'receipt.json'), receiptSha256: createHash('sha256').update(receipt).digest('hex') }));
    const io = liveReviewIo(root);
    assert.ok(io);
    const model = resourceFacts().review.primary;
    for (const [reviewHead, verdict] of [[oldHead, 'fail'], [head, 'warn']] as const) {
      assert.equal(requestReview(io, { pr: 59273, head: reviewHead, actor: 'REVIEW-LOOP', via: 'review-loop' }).ok, true);
      assert.equal(recordReviewResult(io, { pr: 59273, head: reviewHead, actor: 'REVIEW-LOOP', via: 'review-loop',
        reviewer: model, model, reviewed: true, verdict, must: verdict === 'fail' ? ['supervisor proof remains broken'] : [], securityFindings: [] }).ok, true);
    }
    const review = readLandReviewLive(root, 59273, head);
    assert.equal(review?.verdict, 'warn');
    assert.deepEqual(review?.securityFindings, []);
    assert.equal(readLandReviewLive(root, 59273, 'f'.repeat(40)), null);
    const hold = createLiveReviewHold({ stateRoot: root, configRoot: root, winRepo: repo, accept: r => acceptReviewRecord(r).ok,
      carries: () => ({ same: false, unmeasured: false, reason: 'different-head' }) });
    const admission = hold.admission(pr, receiptDir, null);
    assert.ok(admission.admit, `direct admission: ${JSON.stringify(admission)}`);
    const reads: Array<{ pr: number; head: string; admit: boolean; via?: string }> = [];
    const landed: Array<{ pr: number; head: string }> = [];
    const deps: LandDeps = {
      now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: root, mode: 'live', slots: 1, synthetic: true,
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (n, h) => n === 59273 && h === head ? { dir: receiptDir, head: h, host: 'simhost', focused: ['cleanup.test.ts'], rawDir: '', focusedExit: 0 } : null,
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      reviewHold: (p, r) => { const result = hold.admission(p, r?.dir ?? null, null); if (!result.admit) throw new Error(`review refused: ${JSON.stringify(result)}`); reads.push({ pr: p.number, head: p.head, admit: result.admit, ...(result.admit ? { via: result.via } : {}) }); return result; },
      staleRevert: () => ({ ok: true }), land: async p => { landed.push({ pr: p.number, head: p.head }); return { rc: 0, text: '' }; },
      post: () => {}, record: () => {},
    };
    const result = await tickLand(deps);
    assert.equal(result.error, undefined);
    assert.deepEqual(reads.find(r => r.pr === 59273 && r.head === head), { pr: 59273, head: '54aec008f9ecdaa2f0e3d01d278daf3a38dba5f8', admit: true, via: 'clear' }, `review admission: ${JSON.stringify(reads)}`);
    assert.equal(result.decisions.find(d => d.pr === 59273)?.action, 'land');
    assert.deepEqual(landed, [{ pr: 59273, head: '54aec008f9ecdaa2f0e3d01d278daf3a38dba5f8' }]);
    ctx.recorder.event('land.repair.59273', { head, review: 'warn', action: 'land' });
    return { ok: true };
  },
}];
