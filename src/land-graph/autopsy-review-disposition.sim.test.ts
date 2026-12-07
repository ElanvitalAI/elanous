// AUTOPSY-LAND-REVIEW-DISPOSITION (0.4.2 P2) — structural fix & E4 sim proof for the 13 repeated
// `land:review-disposition` failures (pr:40574, pr:37793, pr:37809, pr:40107, pr:40408, pr:41117).
// Root cause: op-direct-land-v2.sh wraps every op-waiver.sh exit into rc=5 (`STOP waiver rc=$rc`),
// and classifyLandExit mapped all rc=5 exits to sticky `review-disposition` even when op-waiver.sh
// exited rc=3 (PR head moved mid-land, transient empty `gh pr view`, or stacked non-main base).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendLedger,
  classifyLandExit,
  classifyReviewAxes,
  decide,
  readLedger,
  stickyRefusal,
  tickLand,
  type Facts,
  type LandDeps,
  type LedgerRow,
  type PrInfo,
  type Receipt,
} from './land-graph.js';
import { readTerraReview } from '../cli/land-graph-cli.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { extractLandRefusalDeaths } from './refusal-deaths.js';
import { classifyWaiverExit, legacyWaiverMisclassification, waiverCause } from './red-receipt.js';

const ORG = join(mkdtempSync(join(tmpdir(), 'autopsy-rd-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
const hx = (n: number, c = 'a') => `${String(n).padStart(6, '0')}${c.repeat(34)}`;
const mk = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({
  number: n,
  head: hx(n),
  base: 'main',
  draft: false,
  state: 'OPEN',
  title: `pr ${n}`,
  author: 'UX',
  files: [`src/f${n}.ts`],
  headRef: `b${n}`,
  createdAt: '2026-11-30T05:00:00Z',
  ...o,
});
const rc = (pr: number, head: string): Receipt => ({
  dir: `/r/${pr}-${head.slice(0, 12)}-simhost`,
  head,
  host: 'simhost',
  focused: [`src/f${pr}.test.ts`],
  rawDir: '',
  focusedExit: 0,
});

describe('AUTOPSY-LAND-REVIEW-DISPOSITION E4 sim', () => {
  test('classifyLandExit / classifyWaiverExit separates rc=3 (head-moved / gh-error / base-not-main) and rc=2/5 from genuine rc=6 review-disposition', () => {
    expect(classifyLandExit(5, 'REFUSE PR base=feat/stack (main 아님)\nSTOP waiver rc=3')).toBe('base-not-main');
    expect(classifyLandExit(5, 'REFUSE 현재 PR head() 와 다르다\nSTOP waiver rc=3')).toBe('gh-error');
    expect(classifyLandExit(5, `REFUSE 현재 PR head(${hx(41117, 'b')}) 와 다르다\nSTOP waiver rc=3`)).toBe('head-moved');
    expect(classifyLandExit(5, 'STOP waiver rc=3')).toBe('head-moved');
    expect(classifyLandExit(5, 'REFUSE head 는 40자\nSTOP waiver rc=2')).toBe('land-error');
    expect(classifyLandExit(5, 'REFUSE extra.json 해석 실패\nSTOP waiver rc=5')).toBe('land-error');
    expect(classifyLandExit(5, 'REFUSE same-head FAIL mustFix 2건 처분 필요\nSTOP waiver rc=6')).toBe('review-disposition');
    expect(classifyWaiverExit('STOP waiver rc=6')).toBe('review-disposition');
    expect(waiverCause('ok\nREFUSE same-head FAIL mustFix 2건 처분 필요\nSTOP waiver rc=6')).toBe(
      ' · REFUSE same-head FAIL mustFix 2건 처분 필요',
    );
  });

  test('tickLand treats transient waiver rc=3 (empty gh / mid-land head move) as non-sticky retryable and preserves genuine rc=6 sticky review-disposition', async () => {
    const s = mkdtempSync(join(tmpdir(), 'autopsy-rd-tick-'));
    try {
      const prEmptyGh = mk(41117);
      const prHeadMoved = mk(40574);
      const prRealDisp = mk(40282);
      const newHead40574 = hx(40574, 'b');

      let attempt41117 = 0;
      let moved40574 = false;
      const landed: number[] = [];
      const cards: string[] = [];

      const d: LandDeps = {
        now: () => new Date('2026-12-01T04:00:00Z'),
        stateRoot: s,
        mode: 'live',
        slots: 4,
        org: { path: ORG },
        listPrs: async () => [
          prEmptyGh,
          moved40574 ? { ...prHeadMoved, head: newHead40574 } : prHeadMoved,
          prRealDisp,
        ].filter((p) => !landed.includes(p.number)),
        prNow: async (n) => {
          if (n === prEmptyGh.number) return { ...prEmptyGh, state: landed.includes(n) ? 'MERGED' : 'OPEN' };
          if (n === prHeadMoved.number) {
            return {
              ...prHeadMoved,
              head: moved40574 ? newHead40574 : prHeadMoved.head,
              state: landed.includes(n) ? 'MERGED' : 'OPEN',
            };
          }
          return { ...prRealDisp, state: landed.includes(n) ? 'MERGED' : 'OPEN' };
        },
        receipt: (n, h) => rc(n, h),
        olderReceiptHead: () => null,
        focused: () => ({ pass: 4, fail: 0 }),
        security: () => [],
        staleRevert: () => ({ ok: true }),
        land: async (pr) => {
          if (pr.number === prEmptyGh.number) {
            attempt41117 += 1;
            if (attempt41117 === 1) {
              return { rc: 5, text: 'REFUSE 현재 PR head() 와 다르다\nSTOP waiver rc=3' };
            }
            landed.push(pr.number);
            return { rc: 0, text: '' };
          }
          if (pr.number === prHeadMoved.number) {
            if (!moved40574) {
              moved40574 = true;
              return { rc: 5, text: `REFUSE 현재 PR head(${newHead40574}) 와 다르다\nSTOP waiver rc=3` };
            }
            landed.push(pr.number);
            return { rc: 0, text: '' };
          }
          return { rc: 5, text: 'REFUSE same-head FAIL mustFix 1건 처분 누락\nSTOP waiver rc=6' };
        },
        post: (_to, body) => { cards.push(body); },
        record: () => {},
      };

      // Tick 1: #41117 gets transient gh-error, #40574 gets transient head-moved, #40282 gets real sticky review-disposition.
      const t1 = await tickLand(d);
      expect(t1.landed).toEqual([]);
      const rows1 = readLedger(s).filter((r) => r.event === 'refused');
      expect(rows1.find((r) => r.pr === 41117)?.cls).toBe('gh-error');
      expect(rows1.find((r) => r.pr === 40574)?.cls).toBe('head-moved');
      const r40282 = rows1.find((r) => r.pr === 40282);
      expect(r40282?.cls).toBe('review-disposition');
      expect(r40282?.why).toContain('REFUSE same-head FAIL mustFix 1건 처분 누락');
      // Neither #41117 nor #40574 received a false Terra review-disposition card.
      expect(cards.filter((c) => c.includes('#41117') && c.includes('review-disposition'))).toEqual([]);
      expect(cards.filter((c) => c.includes('#40574') && c.includes('review-disposition'))).toEqual([]);
      expect(cards.some((c) => c.includes('#40282') && c.includes('review-disposition'))).toBe(true);

      // Tick 2: #41117 (same head, transient gh-error) and #40574 (new head) both land cleanly; #40282 stays sticky-refused.
      const t2 = await tickLand(d);
      expect(t2.landed.sort((a, b) => a - b)).toEqual([40574, 41117]);
      expect(t2.decisions.find((x) => x.pr === 40282)).toMatchObject({ action: 'refuse', cls: 'review-disposition' });
    } finally {
      rmSync(s, { recursive: true, force: true });
    }
  });

  test('legacy misclassified STOP waiver rc=3 rows no longer stick in stickyRefusal or inflate autopsy land-refusal deaths', async () => {
    const s = mkdtempSync(join(tmpdir(), 'autopsy-rd-legacy-'));
    try {
      const legacyPr = mk(40408);
      const realPr = mk(39625);
      const legacyRow: LedgerRow = {
        at: '2026-11-29T12:44:15.310Z',
        pr: legacyPr.number,
        head: legacyPr.head,
        mode: 'live',
        event: 'refused',
        cls: 'review-disposition',
        why: 'STOP waiver rc=3',
      };
      const realRow: LedgerRow = {
        at: '2026-11-29T13:00:00.000Z',
        pr: realPr.number,
        head: realPr.head,
        mode: 'live',
        event: 'refused',
        cls: 'review-disposition',
        why: 'STOP waiver rc=6',
      };

      expect(legacyWaiverMisclassification('review-disposition', 'STOP waiver rc=3')).toBe(true);
      expect(legacyWaiverMisclassification('review-disposition', 'gate refused this head: STOP waiver rc=3')).toBe(true);
      expect(legacyWaiverMisclassification('review-disposition', 'STOP waiver rc=6')).toBe(false);

      expect(stickyRefusal([legacyRow], legacyPr.number, legacyPr.head, 'ctx').binding).toBeUndefined();
      expect(stickyRefusal([realRow], realPr.number, realPr.head, 'ctx').binding?.cls).toBe('review-disposition');

      const { deaths } = extractLandRefusalDeaths([legacyRow, realRow], Date.parse('2026-11-28T00:00:00Z'), classifyLandExit);
      expect(deaths.map((d) => d.ref)).toEqual(['pr:39625']);

      appendLedger(s, legacyRow);
      appendLedger(s, realRow);
      const landed: number[] = [];
      const d: LandDeps = {
        now: () => new Date('2026-12-01T04:05:00Z'),
        stateRoot: s,
        mode: 'live',
        slots: 2,
        org: { path: ORG },
        listPrs: async () => [legacyPr, realPr],
        prNow: async (n) => ({ ...[legacyPr, realPr].find((p) => p.number === n)!, state: landed.includes(n) ? 'MERGED' : 'OPEN' }),
        receipt: (n, h) => rc(n, h),
        olderReceiptHead: () => null,
        focused: () => ({ pass: 3, fail: 0 }),
        security: () => [],
        staleRevert: () => ({ ok: true }),
        land: async (pr) => { landed.push(pr.number); return { rc: 0, text: '' }; },
        post: () => {},
        record: () => {},
      };
      const t = await tickLand(d);
      expect(t.landed).toEqual([40408]);
      expect(t.decisions.find((x) => x.pr === 39625)).toMatchObject({ action: 'refuse', cls: 'review-disposition' });
    } finally {
      rmSync(s, { recursive: true, force: true });
    }
  });

  // TC prescription (triage2-struct3-tc-prescription-0958z.md §3): 3-axis separation & 4-case unit verification.
  describe('3-axis review separation (security4PathContact vs actualSecurity4Findings vs functionalMustFix)', () => {
    const REVIEW_MODEL = resourceFacts().review.primary;
    const baseFacts = (pr: PrInfo, terra: Facts['terra']): Facts => ({
      pr,
      receipt: rc(pr.number, pr.head),
      olderReceiptHead: null,
      focused: { pass: 5, fail: 0 },
      hold: null,
      security: [],
      terra,
      landedBefore: false,
      org: { path: ORG },
    });

    test('Case 1: security4PathContact alone with review PASS/WARN (0 security findings, 0 mustFix) lands without security block', () => {
      const secPathPr = mk(41901, { files: ['src/oauth/token.ts'] });
      const axesPass = classifyReviewAxes(secPathPr.files, { verdict: 'pass', securityFindings: [], mustFix: [] });
      expect(axesPass.security4PathContact).toEqual(['auth:src/oauth/token.ts']);
      expect(axesPass.actualSecurity4Findings).toEqual([]);
      expect(axesPass.functionalMustFix).toEqual([]);
      expect(axesPass.autoWaiverAllowed).toBe(true);

      expect(decide(baseFacts(secPathPr, { verdict: 'pass', securityFindings: [], mustFix: [] })).action).toBe('land');
      expect(decide(baseFacts(secPathPr, { verdict: 'warn', securityFindings: [], mustFix: [] })).action).toBe('land');
      // No review on file yet -> waits on review-required (trigger only, NOT security-finding).
      expect(decide(baseFacts(secPathPr, null))).toMatchObject({ action: 'wait', cls: 'review-required' });
    });

    test('Case 2: actualSecurity4Findings binds as refuse security-finding and forbids auto-waiver or triage clear', () => {
      const dir = mkdtempSync(join(tmpdir(), 'autopsy-3axis-sec-'));
      try {
        const pr = mk(41902, { files: ['src/oauth/token.ts'] });
        writeFileSync(join(dir, `pr-${pr.number}-${pr.head.slice(0, 12)}.json`), JSON.stringify({
          verdict: 'fail',
          reviewed: true,
          model: REVIEW_MODEL,
          headCommit: pr.head,
          securityClass: 'secret-leak',
          securityFindings: [{ securityClass: 'secret-leak', text: 'raw token written to stderr' }],
          mustFix: ['remove token from log'],
        }));
        // Even if a triage file tries to clear it, security findings NEVER clear.
        writeFileSync(join(dir, `triage-${pr.number}-${pr.head.slice(0, 12)}.json`), JSON.stringify({
          verdict: 'clear',
          headCommit: pr.head,
          by: 'CLAUDE-OP',
          dispositions: [{ index: 0, disposition: 'waived' }],
        }));

        const review = readTerraReview(dir, pr.number, pr.head);
        expect(review?.securityFindings.length).toBeGreaterThan(0);
        const axes = classifyReviewAxes(pr.files, review);
        expect(axes.actualSecurity4Findings.length).toBeGreaterThan(0);
        expect(axes.autoWaiverAllowed).toBe(false);
        expect(decide(baseFacts(pr, review))).toMatchObject({ action: 'refuse', cls: 'security-finding' });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test('Case 3: non-security functionalMustFix (verdict=fail, securityFindings=[], mustFix>0) refuses as review-must-fix and blocks loop:* auto-waiver', () => {
      const dir = mkdtempSync(join(tmpdir(), 'autopsy-3axis-func-'));
      try {
        const pr = mk(41903, { files: ['src/oauth/token.ts'] });
        writeFileSync(join(dir, `pr-${pr.number}-${pr.head.slice(0, 12)}.json`), JSON.stringify({
          verdict: 'fail',
          reviewed: true,
          model: REVIEW_MODEL,
          headCommit: pr.head,
          securityClass: null,
          securityFindings: null,
          findings: [],
          mustFix: ['seal verification skipped on empty payload', 'Goodhart test asserts mock instead of real output'],
        }));
        // Automated loop:* triage clear MUST NOT auto-waive functional mustFix.
        writeFileSync(join(dir, `triage-${pr.number}-${pr.head.slice(0, 12)}.json`), JSON.stringify({
          verdict: 'clear',
          headCommit: pr.head,
          by: 'loop:review',
        }));

        const review = readTerraReview(dir, pr.number, pr.head);
        expect(review).toEqual({
          verdict: 'fail',
          securityFindings: [],
          mustFix: ['seal verification skipped on empty payload', 'Goodhart test asserts mock instead of real output'],
        });
        const axes = classifyReviewAxes(pr.files, review);
        expect(axes.actualSecurity4Findings).toEqual([]);
        expect(axes.functionalMustFix.length).toBe(2);
        expect(axes.autoWaiverAllowed).toBe(false);

        const d = decide(baseFacts(pr, review));
        expect(d.action).toBe('refuse');
        expect(d.cls).toBe('review-must-fix');
        expect(d.cls).not.toBe('security-finding');
        expect(d.cls).not.toBe('review-required');
        expect(d.why).toContain('auto-waiver forbidden');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test('Case 4: functionalMustFix clears ONLY on complete CLAUDE-OP/OP per-finding disposition (partial or non-OP disposition stays refused)', () => {
      const dir = mkdtempSync(join(tmpdir(), 'autopsy-3axis-disp-'));
      try {
        const pr = mk(41904, { files: ['src/core-turn/runner.ts'] });
        const findings = ['regression in retry loop', 'missing rollback check'];
        writeFileSync(join(dir, `pr-${pr.number}-${pr.head.slice(0, 12)}.json`), JSON.stringify({
          verdict: 'fail',
          reviewed: true,
          model: REVIEW_MODEL,
          headCommit: pr.head,
          securityFindings: [],
          mustFix: findings,
        }));

        // Partial disposition (only 1 of 2 findings answered) -> still refused as review-must-fix.
        writeFileSync(join(dir, `triage-${pr.number}-${pr.head.slice(0, 12)}.json`), JSON.stringify({
          verdict: 'clear',
          headCommit: pr.head,
          by: 'CLAUDE-OP',
          dispositions: [{ index: 0, disposition: 'verified non-blocking FU' }],
        }));
        const partialReview = readTerraReview(dir, pr.number, pr.head);
        expect(decide(baseFacts(pr, partialReview))).toMatchObject({ action: 'refuse', cls: 'review-must-fix' });

        // Complete individual per-finding disposition by CLAUDE-OP covering all findings -> clears to warn & lands.
        writeFileSync(join(dir, `triage-${pr.number}-${pr.head.slice(0, 12)}.json`), JSON.stringify({
          verdict: 'clear',
          headCommit: pr.head,
          by: 'CLAUDE-OP',
          dispositions: [
            { index: 0, disposition: 'verified fixed in caller path · FU tracked' },
            { index: 1, disposition: 'false positive · rollback covered by guard' },
          ],
        }));
        const clearedReview = readTerraReview(dir, pr.number, pr.head);
        expect(clearedReview).toEqual({ verdict: 'warn', securityFindings: [], mustFix: [] });
        expect(decide(baseFacts(pr, clearedReview)).action).toBe('land');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
