import { strictEqual, throws } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendLedger, decide, landOne, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold, loadReviewHoldPolicy, writeReviewWaiver } from '../../../land-graph/review-hold.js';
import { trainReviewVerdict } from '../../../land-graph/train/review-dispatch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-RULING-ONE-LEDGER',
  title: 'One ruling by DIRECTOR/CROWN releases both landing lines for that exact head only',
  async run(ctx) {
    try {
      const root = mkdtempSync(join(ctx.universeRoot, 'ruling-'));
      const prNumber = 50251;
      const headA = '11223344556677889900aabbccddeeff00112233';
      const headB = 'abcdefabcdef11223344556677889900aabbccdd';
      const otherHead = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
      const policy = { ...loadReviewHoldPolicy(), absenceDelegation: null, gateCodePaths: null, failBlocksSecurityOnly: false,
        delegations: [{ id: 'sim-absence', grantedAt: '2020-01-01T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z' }] };

      const reviewDir = join(root, 'review-results');
      mkdirSync(reviewDir, { recursive: true });
      writeFileSync(join(reviewDir, `pr-${prNumber}-${headA.slice(0, 12)}.json`), JSON.stringify({
        verdict: 'fail', reviewed: true, model: 'terra', headCommit: headA,
        securityFindings: [], mustFix: ['remaining edge finding'],
      }));

      const receiptDir = join(root, 'receipt');
      mkdirSync(receiptDir, { recursive: true });
      const bytes = JSON.stringify({ pr: prNumber, head: headA, host: 'sim', status: 'GREEN', security: { status: 'OK', candidates: [] } });
      writeFileSync(join(receiptDir, 'receipt.json'), bytes);
      writeFileSync(join(receiptDir, 'SUMMARY.json'), JSON.stringify({
        pr: prNumber, head: headA, host: 'sim', status: 'GREEN',
        receipt: join(receiptDir, 'receipt.json'), receiptSha256: createHash('sha256').update(bytes).digest('hex'),
      }));

      const gate = () => createLiveReviewHold({
        stateRoot: root, configRoot: root, policy: () => policy, postLand: () => false,
        accept: () => true, carries: () => ({ same: true, via: 'patch-id', patchId: 'main-merge' }),
      });

      const prA: PrInfo = { number: prNumber, head: headA, base: 'main', draft: false, state: 'OPEN', title: 'edge', author: 'sim', files: ['src/a.ts'] };
      const prB: PrInfo = { ...prA, head: headB };
      let lands = 0;
      const deps: Pick<LandDeps, 'stateRoot' | 'mode' | 'receipt' | 'prNow' | 'reviewHold' | 'land'> = {
        stateRoot: root, mode: 'live',
        receipt: (_n, h) => ({ dir: receiptDir, head: h, host: 'sim', focused: ['src/a.ts'], rawDir: '', focusedExit: 0 }),
        prNow: async () => prA,
        reviewHold: (pr, receipt) => gate().admission(pr, receipt?.dir ?? null, null),
        land: async () => { lands++; return { rc: 0, text: 'landed' }; },
      };

      const trainVerdict = (pr: PrInfo) => trainReviewVerdict({
        admission: gate().admission(pr, receiptDir, null),
        terra: null, supplyEmpty: null,
        dispatch: () => ({ state: 'asked', line: 'asked' }), record: () => {},
      });

      const terraA = { verdict: 'fail', securityFindings: [] as string[], mustFix: ['remaining edge finding'] };
      const decideA = (reviewHold = gate().admission(prA, receiptDir, null)) => decide({
        pr: prA,
        receipt: { dir: receiptDir, head: headA, host: 'sim', focused: ['src/a.ts'], rawDir: '', focusedExit: 0 },
        focused: { pass: 1, fail: 0 }, olderReceiptHead: null, hold: null, landedBefore: false, security: [], terra: terraA,
        reviewHold,
      });

      // U1: while PR waits on open review FAIL, both landing lines hold it.
      appendLedger(root, { at: new Date().toISOString(), pr: prNumber, head: headA, mode: 'live', event: 'landing' });
      strictEqual((await landOne(deps, prNumber, headA, { why: 'scene' })).rc, 97);
      strictEqual(decideA().action, 'refuse');
      strictEqual(trainVerdict(prA).verdict, 'FAIL');

      // E1: non-DIRECTOR/CROWN writers are refused by the door.
      let refusedWriter = false;
      try { writeReviewWaiver(root, policy, { pr: prNumber, head: headA, by: 'TC', via: 'tty', reason: `@${headA.slice(0, 12)} REVIEW-${prNumber}-EDGE: forged` }); }
      catch { refusedWriter = true; }
      strictEqual(refusedWriter, true);

      // E1: ruling naming another head does not count (neither mismatched @head nor another head's row).
      // …nor does a mark that is not exactly this head: too short, one wrong character, not a commit id. The door refuses it, and a row
      // that is in the ledger anyway answers nothing.
      const h12 = headA.slice(0, 12), wrongLast = `${headA.slice(0, 11)}${headA[11] === '0' ? '1' : '0'}`;
      for (const mark of [otherHead.slice(0, 12), headA.slice(0, 7), headA.slice(0, 11), wrongLast, headA.slice(0, 13), headA, `${h12}zz`, 'head', '']) {
        const row = { pr: prNumber, head: headA, by: 'DIRECTOR', via: 'tty', reason: `@${mark} REVIEW-${prNumber}-EDGE: wrong` };
        throws(() => writeReviewWaiver(root, policy, row), /the first 12 characters/, mark);
        const side = join(root, `mark-${mark}`); mkdirSync(join(side, 'land-graph'), { recursive: true });
        writeFileSync(join(side, policy.waiverLedger), `${JSON.stringify({ ...row, at: new Date().toISOString() })}\n`);
        const admission = createLiveReviewHold({ stateRoot: side, configRoot: root, policy: () => policy, postLand: () => false,
          accept: () => true, carries: () => ({ same: false, unmeasured: false, reason: 'different head' }) }).admission(prA, receiptDir, null);
        strictEqual(admission.admit === false || admission.ruled !== true, true, mark);
        strictEqual(decideA(admission).action, 'refuse', mark);
      }
      writeReviewWaiver(root, policy, { pr: prNumber, head: otherHead, by: 'DIRECTOR', via: 'tty', reason: `@${otherHead.slice(0, 12)} REVIEW-${prNumber}-EDGE: other` });
      strictEqual(trainVerdict(prA).verdict, 'FAIL');

      // E1: TEST-DELETE ruling does not waive an open review FAIL.
      writeReviewWaiver(root, policy, { pr: prNumber, head: headA, by: 'DIRECTOR', via: 'tty', reason: `@${headA.slice(0, 12)} TEST-DELETE-${prNumber}: intentional` });
      strictEqual(trainVerdict(prA).verdict, 'FAIL');

      // A delegated waiver, or one carried from another head of the same change, opens the review gate but leaves the finding open.
      const other = (by: string, reason: string, head: string) => {
        const side = join(root, `${by.slice(0, 3)}-${head.slice(0, 4)}`); mkdirSync(side);
        writeReviewWaiver(side, policy, { pr: prNumber, head, by, via: 'tty', reason });
        const admission = createLiveReviewHold({ stateRoot: side, configRoot: root, policy: () => policy, postLand: () => false,
          accept: () => true, carries: () => ({ same: true, via: 'patch-id', patchId: 'main-merge' }) }).admission(prA, receiptDir, null);
        return `${admission.admit && admission.via}/${decideA(admission).action}`;
      };
      strictEqual(other('DELEGATION:sim-absence', 'absence delegation', headA), 'waiver/refuse');
      strictEqual(other('OP', 'edge only', otherHead), 'waiver/refuse');

      // C1: DIRECTOR writes REVIEW-<PR>-EDGE for headA -> both landing lines admit headA (including after fresh gate reload).
      writeReviewWaiver(root, policy, { pr: prNumber, head: headA, by: 'DIRECTOR', via: 'tty', reason: `@${headA.slice(0, 12)} REVIEW-${prNumber}-EDGE: remaining findings non-blocking` });
      strictEqual(decideA().action, 'land');
      strictEqual((await landOne(deps, prNumber, headA, { why: 'scene' })).rc, 0);
      strictEqual(trainVerdict(prA).verdict, 'PASS');
      strictEqual(lands, 1);

      // C1: new headB does not inherit the ruling even with same PR-own diff.
      strictEqual(trainVerdict(prB).verdict, 'FAIL');
      strictEqual(gate().admission(prB, receiptDir, null).admit, false);

      ctx.recorder.event('ruling-one-ledger', { directorAdmitted: true, bothLinesReleased: true, newHeadHeld: true });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'LAND-RULING-ONE-LEDGER failed');
    }
  },
}];
