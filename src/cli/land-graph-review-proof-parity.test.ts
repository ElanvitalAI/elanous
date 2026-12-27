import { beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { legacyReviewSecurityCount } from '../kit/review-loop/proof.js';
import { LAND_REVIEW_HOLD_POLICY_FILE, loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../land-graph/review-hold.js';
import { readTerraReview } from './land-graph-cli.js';

// SEC4-REVIEW-PATH-ONLY (#43886 review must-fix · r3 should-fix): the land reader (readTerraReview) and the admission (reviewAdmission)
// judge the SAME review file — PASS/WARN/FAIL × security-4 findings 0 / 1 / absent key (the writer's empty list = 0) / malformed
// (unknown) × an unsettled core proof — the same way, under the shipped policy (proof_blocks_clear_verdict: false) and under a strict
// override (true). An unknown count never clears on either side. Every write goes to a tmp dir — the repo tree stays unchanged.
const H = 'd'.repeat(40);
const PR = 43886;
const REPO = join(import.meta.dir, '..', '..');
const proof = { findings: [{ text: 'core scene not proven', class: 'core' as const }] };
const facts = (security: number | undefined, verdict: string): ReviewHoldFacts => ({
  pr: PR, head: H, title: 't', labels: [], files: ['src/pty/registry.ts'], landHold: null, pregateSecurity: null, waivers: [],
  reviews: [{ head: H, verdict, reviewer: 'gpt-6.1-terra', at: '2026-12-08T15:00:00Z', ...(security === undefined ? {} : { security }), proof, settled: false }],
  carries: () => ({ same: false, unmeasured: false, reason: 'one head' }),
});
// The security axis of the review file under test — the four shapes a land reader can meet.
const SECURITY_SHAPES = {
  zero: { securityFindings: [] },
  one: { securityFindings: [{ kind: 'auth', text: 'no check' }] },
  absent: {},
  malformed: { securityFindings: null },
} as const;
const gitStatus = () => {
  const r = spawnSync('git', ['status', '--porcelain'], { cwd: REPO, encoding: 'utf8' });
  expect(r.status).toBe(0);
  return r.stdout;
};

describe('readTerraReview ↔ reviewAdmission parity for a classified review with an unsettled core proof', () => {
  let statusBefore = '';
  beforeAll(() => { statusBefore = gitStatus(); });
  const shippedText = readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8');
  const strictText = shippedText.replace(/^proof_blocks_clear_verdict: false$/m, 'proof_blocks_clear_verdict: true');
  test('the strict override really flips the knob', () => {
    expect(strictText).not.toBe(shippedText);
  });
  for (const [name, text, clears] of [['shipped', shippedText, true], ['strict', strictText, false]] as const) {
    test(`${name} policy: reader and admission agree on every verdict × security shape`, () => {
      const root = mkdtempSync(join(tmpdir(), `review-parity-${name}-`));
      // The reader looks for a review ledger at <dir>/.. — keep that inside the tmp root, never the shared tmpdir.
      const dir = join(root, 'review-results');
      mkdirSync(dir);
      const policyFile = join(root, 'land-review-hold.yaml');
      writeFileSync(policyFile, text);
      const prior = process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY;
      process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY = policyFile;
      try {
        const policy = loadReviewHoldPolicy(policyFile);
        expect(policy.proofBlocksClearVerdict).toBe(!clears);
        for (const verdict of ['pass', 'warn', 'fail']) {
          for (const [shape, axis] of Object.entries(SECURITY_SHAPES)) {
            const file: Record<string, unknown> = {
              verdict, reviewed: true, headCommit: H, model: 'gpt-6.1-terra', mustFix: [], findings: proof.findings, ...axis,
            };
            writeFileSync(join(dir, `pr-${PR}-${H.slice(0, 12)}.json`), JSON.stringify(file));
            const count = legacyReviewSecurityCount(file);
            expect(count).toBe(({ zero: 0, one: 1, absent: 0, malformed: undefined } as const)[shape as keyof typeof SECURITY_SHAPES]);
            const read = readTerraReview(dir, PR, H);
            expect(read).not.toBeNull();
            const readerClears = ['pass', 'warn'].includes(read!.verdict.toLowerCase()) && read!.securityFindings.length === 0;
            const admission = reviewAdmission(facts(count, verdict), policy);
            const expected = clears && verdict !== 'fail' && count === 0;
            expect({ verdict, shape, reader: readerClears, admit: admission.admit }).toEqual({ verdict, shape, reader: expected, admit: expected });
            // The reader's sec.length relaxation never passes an unknown count (malformed file) — whatever the verdict or policy.
            if (count === undefined) expect({ shape, verdict, reader: read!.verdict }).toEqual({ shape, verdict, reader: 'fail' });
          }
          // An unknown security-4 count (ledger row without securityFindings) never clears, whatever the verdict or policy.
          expect(reviewAdmission(facts(undefined, verdict), policy)).toMatchObject({ admit: false, cls: 'review-fail' });
        }
      } finally {
        if (prior === undefined) delete process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY;
        else process.env.ELANOUS_LAND_REVIEW_HOLD_POLICY = prior;
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
  test('empty legacy findings preserve must-fix without bypassing explicit or invalid proof', () => {
    const root = mkdtempSync(join(tmpdir(), 'review-legacy-must-fix-'));
    const dir = join(root, 'review-results');
    mkdirSync(dir);
    try {
      const base = { verdict: 'fail', reviewed: true, headCommit: H, model: 'gpt-6.1-terra', securityFindings: [], findings: [], mustFix: ['repair the caller'] };
      const file = join(dir, `pr-${PR}-${H.slice(0, 12)}.json`);
      writeFileSync(file, JSON.stringify(base));
      expect(readTerraReview(dir, PR, H)).toEqual({ verdict: 'fail', securityFindings: [], mustFix: ['repair the caller'] });
      for (const marker of [{ coreClear: false }, { securityClear: false }, { invalidFindings: true }]) {
        writeFileSync(file, JSON.stringify({ ...base, ...marker }));
        expect(readTerraReview(dir, PR, H)).toEqual({ verdict: 'fail', securityFindings: [], mustFix: [] });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('an explicit false invalidFindings marker remains on the classified proof path', () => {
    const root = mkdtempSync(join(tmpdir(), 'review-explicit-proof-'));
    const dir = join(root, 'review-results');
    mkdirSync(dir);
    try {
      const file = join(dir, `pr-${PR}-${H.slice(0, 12)}.json`);
      writeFileSync(file, JSON.stringify({ verdict: 'fail', reviewed: true, headCommit: H, model: 'gpt-6.1-terra', securityFindings: [], findings: [], mustFix: ['repair the caller'], invalidFindings: false }));
      expect(readTerraReview(dir, PR, H)).toEqual({ verdict: 'fail', securityFindings: [], mustFix: [] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  test('the scenes left the repo tree unchanged (graphs/policies/*.yaml and every other tracked file)', () => {
    expect(gitStatus()).toBe(statusBefore);
  });
});
