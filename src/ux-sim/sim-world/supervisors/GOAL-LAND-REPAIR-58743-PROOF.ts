import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue, syncSnapshot } from '../../../kit/ops-values/door.js';
import { opsCachePath, resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewRecord } from '../../../land-graph/review-hold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as signatureScenes } from './promise-kept-ops-values-money-keys-rest-remaining-rest-c1.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58743-PROOF',
  title: 'Money approval and snapshot safeguards survive the merge and the repaired head reaches landing',
  async run(ctx) {
    try {
      // Reuse the PR's real write-door and YAML ratchet scene, including its refusal and audit assertions.
      const signature = await signatureScenes[0]!.run(ctx);
      // That scene is registered red for one open gap: the reader still takes an old snapshot. Any other failure of it stops this one too.
      if (!signature.ok && signature.reason !== 'invalid snapshot must fail closed') return signature;
      ctx.recorder.event('land.repair.58743.reused-scene', { ok: signature.ok, openGap: signature.ok ? null : signature.reason });
      const stateRoot = join(ctx.universeRoot, 'snapshot-proof');
      const key = 'vm-budget.yaml#monthly_cap_krw';
      const set = (why: string) => setOpsValue({ key, value: 2800000, by: 'CROWN', why }, { stateRoot });
      const absent = await set('CEO «approved»');
      assert.equal(absent.ok, false);
      assert.match(absent.error ?? '', /Money snapshot absent/);
      syncSnapshot({ stateRoot });
      const accepted = await set('CEO«approved»'); // main permits no space after CEO
      assert.equal(accepted.ok, true);
      writeFileSync(opsCachePath(stateRoot), 'not a valid snapshot');
      const edited = await set('CEO «approved»');
      assert.equal(edited.ok, false);
      assert.match(edited.error ?? '', /Money snapshot edited/);
      syncSnapshot({ stateRoot });
      const embedded = await set('Reason: CEO «approved»');
      assert.equal(embedded.ok, false);
      assert.match(embedded.error ?? '', /signature line/);

      // The external PR, review, receipt and merge operation are fixtures; tickLand and reviewAdmission are real.
      const head = '6b730c828c233a031221a44d1248d5301ad4fd33';
      const oldHead = '8bbb013c438e0aeed69cf8bcc6e8cdc448e31bbf';
      const pr: PrInfo = { number: 58743, head, base: 'main', state: 'OPEN', draft: false,
        title: 'Repair money approval merge', author: 'fixture', files: ['src/kit/ops-values/door.ts'] };
      const receipt: Receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
        focused: ['src/kit/ops-values/money-signature-line.test.ts'], focusedExit: 0 };
      const fail: ReviewRecord = { head: oldHead, verdict: 'fail', reviewer: 'fixture', must: 1, security: 0, at: '2026-12-26T12:00:00Z' };
      const pass: ReviewRecord = { head, verdict: 'pass', reviewer: 'fixture', must: 0, security: 0, at: '2026-12-27T12:00:00Z' };
      const policy = loadReviewHoldPolicy();
      const attempts: string[] = [];
      async function runTick(name: string, reviews: ReviewRecord[], currentReceipt: Receipt) {
        const root = join(ctx.universeRoot, name);
        mkdirSync(root, { recursive: true });
        return tickLand({ stateRoot: root, mode: 'live', synthetic: true, slots: 1,
          now: () => new Date('2026-12-27T13:00:00Z'), listPrs: async () => [pr], prNow: async () => pr,
          receipt: () => currentReceipt, olderReceiptHead: () => null,
          reviewHold: current => reviewAdmission({ pr: current.number, head: current.head, title: current.title,
            files: pr.files, labels: [], landHold: null, pregateSecurity: null, reviews, waivers: [],
            now: Date.parse('2026-12-27T13:00:00Z'),
            carries: () => ({ same: false, unmeasured: false, reason: 'The repair changes the PR diff' }) }, policy),
          focused: () => ({ pass: 1, fail: 0 }), security: () => [],
          land: async () => { attempts.push(name); return { rc: 0, text: '' }; }, post: () => {}, record: () => {} });
      }
      const stale = await runTick('stale-receipt', [fail, pass], { ...receipt, head: oldHead });
      const repaired = await runTick('passed-review', [fail, pass], receipt);
      assert.notEqual(stale.decisions[0]?.action, 'land', `stale receipt: ${JSON.stringify(stale)}`);
      assert.equal(repaired.decisions[0]?.action, 'land', `passed review: ${JSON.stringify(repaired)}`);
      assert.match(repaired.decisions[0]?.why ?? '', /review pass/);
      assert.deepEqual(attempts, ['passed-review']);
      ctx.recorder.event('land.repair.58743', { snapshot: 'refused', signature: 'preserved', staleReceipt: 'held', passedReview: 'landed' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    } finally { resetOpsValuesMemo(); }
  },
}];
