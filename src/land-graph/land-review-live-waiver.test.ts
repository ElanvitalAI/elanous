// LAND-REPAIR-41588-2 — live integration proof on main's newer review-hold / stage-ledger / 3-axis architecture:
// PR #41588's legacy auto-waiver implementation is superseded on main by readLandReview (#42662), fail_blocks_security_only
// (#43056 / review-hold.ts), and 3-axis classification (#43779 / #43886). This test verifies the integrated live wiring:
// non-security FAIL mustFix via stage-ledger/review.jsonl clears as nonBlockingFailure and lands, while security-4 stays blocked.
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTerraReview } from '../cli/land-graph-cli.js';
import { acceptReviewRecord, resourceFacts } from '../kit/resource-facts/index.js';
import { recordReviewResult, requestReview } from '../kit/stage-ledger/review.js';
import { liveReviewIo, readLandReviewLive } from '../kit/stage-ledger/review-live.js';
import { readLedger, tickLand, type LandDeps, type PrInfo } from './land-graph.js';
import { createLiveReviewHold } from './review-hold.js';

describe('LAND-REPAIR-41588-2 live review-live × land-graph integration', () => {
  test('non-security FAIL mustFix in stage-ledger/review.jsonl auto-waives and lands; security-4 finding stays blocked as security-finding', async () => {
    const root = mkdtempSync(join(tmpdir(), 'land-review-live-waiver-'));
    try {
      const reviewDir = join(root, 'review-results');
      mkdirSync(reviewDir, { recursive: true });
      const org = join(root, 'federation.yaml');
      writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');

      const io = liveReviewIo(root);
      expect(io).not.toBeNull();
      const head = '11223344556677889900aabbccddeeff00112233';
      const reviewModel = resourceFacts().review.primary;
      const prs: PrInfo[] = [
        { number: 60101, head, base: 'main', draft: false, state: 'OPEN', title: 'sec4 non-security mustFix', author: 'DEV', files: ['src/oauth/token.ts'] },
        { number: 60102, head, base: 'main', draft: false, state: 'OPEN', title: 'ordinary scope fail', author: 'DEV', files: ['src/cli/help.ts'] },
        { number: 60103, head, base: 'main', draft: false, state: 'OPEN', title: 'sec4 actual security finding', author: 'DEV', files: ['src/oauth/token.ts'] },
      ];
      for (const pr of prs) {
        const rcDir = join(root, `receipt-${pr.number}`);
        mkdirSync(rcDir, { recursive: true });
        const receiptBytes = JSON.stringify({ pr: pr.number, head, host: 'simhost', status: 'GREEN', security: { status: 'OK', candidates: [] } });
        writeFileSync(join(rcDir, 'receipt.json'), receiptBytes);
        writeFileSync(join(rcDir, 'SUMMARY.json'), JSON.stringify({
          pr: pr.number, head, host: 'simhost', status: 'GREEN',
          receipt: join(rcDir, 'receipt.json'),
          receiptSha256: createHash('sha256').update(receiptBytes).digest('hex'),
        }));
      }

      expect(requestReview(io!, { pr: 60101, head, scope: 'security-4', actor: 'REVIEW-LOOP', via: 'review-loop' }).ok).toBe(true);
      expect(recordReviewResult(io!, {
        pr: 60101, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: reviewModel, model: reviewModel,
        reviewed: true, verdict: 'fail', must: ['add edge-case unit assertion'], securityFindings: [],
      }).ok).toBe(true);

      expect(requestReview(io!, { pr: 60102, head, actor: 'REVIEW-LOOP', via: 'review-loop' }).ok).toBe(true);
      expect(recordReviewResult(io!, {
        pr: 60102, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: reviewModel, model: reviewModel,
        reviewed: true, verdict: 'fail', must: ['tidy doc comment'], securityFindings: [],
      }).ok).toBe(true);

      expect(requestReview(io!, { pr: 60103, head, scope: 'security-4', actor: 'REVIEW-LOOP', via: 'review-loop' }).ok).toBe(true);
      expect(recordReviewResult(io!, {
        pr: 60103, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: reviewModel, model: reviewModel,
        reviewed: true, verdict: 'fail', must: ['remove raw secret'],
        securityFindings: ['secret-leak: raw token written to stderr'],
      }).ok).toBe(true);

      expect(readLandReviewLive(root, 60101, head)).toEqual({
        verdict: 'fail',
        securityFindings: [],
        mustFix: ['add edge-case unit assertion'],
      });
      expect(readLandReviewLive(root, 60102, head)).toEqual({ verdict: 'warn', securityFindings: [] });
      expect(readLandReviewLive(root, 60103, head)).toMatchObject({
        verdict: 'fail',
        securityFindings: ['secret-leak: raw token written to stderr'],
      });

      const liveHold = createLiveReviewHold({
        stateRoot: root,
        configRoot: root,
        accept: (r) => acceptReviewRecord(r).ok,
        carries: () => ({ same: false, unmeasured: false, reason: 'different-head' }),
      });

      const landed: number[] = [];
      const cards: string[] = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-08T10:05:00Z'),
        stateRoot: root,
        mode: 'live',
        slots: 4,
        org: { path: org },
        listPrs: async () => prs,
        prNow: async (n) => {
          const pr = prs.find((p) => p.number === n);
          return pr ? { ...pr, state: landed.includes(n) ? 'MERGED' : 'OPEN' } : null;
        },
        receipt: (n, h) => ({ dir: join(root, `receipt-${n}`), head: h, host: 'simhost', focused: ['src/x.test.ts'], rawDir: '', focusedExit: 0 }),
        olderReceiptHead: () => null,
        focused: () => ({ pass: 3, fail: 0 }),
        security: () => [],
        terra: (n, h) => readTerraReview(reviewDir, n, h),
        reviewHold: (pr, receipt) => liveHold.admission(pr, receipt?.dir ?? null, null),
        staleRevert: () => ({ ok: true }),
        land: async (pr) => { landed.push(pr.number); return { rc: 0, text: '' }; },
        post: (_to, body) => { cards.push(body); },
        record: () => {},
        synthetic: true,
      };

      const result = await tickLand(deps);
      const ledger = readLedger(root);

      expect(landed).toEqual([60101, 60102]);
      expect(landed).not.toContain(60103);

      expect(result.decisions.find((d) => d.pr === 60101)).toMatchObject({ action: 'land' });
      expect(result.decisions.find((d) => d.pr === 60101)?.why).toContain('non-blocking · must 1 → FU');
      expect(result.decisions.find((d) => d.pr === 60102)).toMatchObject({ action: 'land' });
      expect(result.decisions.find((d) => d.pr === 60103)).toMatchObject({ action: 'refuse', cls: 'security-finding' });

      expect(ledger.some((r) => r.pr === 60101 && r.event === 'landed')).toBe(true);
      expect(ledger.some((r) => r.pr === 60102 && r.event === 'landed')).toBe(true);
      expect(ledger.some((r) => r.pr === 60103 && r.event === 'decision' && r.action === 'refuse' && r.cls === 'security-finding')).toBe(true);
      expect(cards.some((b) => b.includes('#60103') && b.includes('security-finding'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
