// TEMP-HQ-SECURITY-ADVISORY — the security-review switch (graphs/policies/security-review.yaml) and decide()'s use of it.
// Expected values are independent literals (rule 11): no product constant or render function builds them.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, planPostLandReviews, type Facts, type LedgerRow } from './land-graph.js';
import { hqIsTemporary, loadSecurityReviewPolicy, parseSecurityReviewPolicy, securityReviewState } from './security-review-policy.js';

const NOW = new Date('2026-12-03T12:00:00Z');
const inDays = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString();
const yamlWith = (o: { mode?: string; whileV?: string; end?: string | null; line?: string | null }) => [
  'version: 1',
  `mode: ${o.mode ?? 'advisory'}`,
  `while: ${o.whileV ?? 'hq-temporary'}`,
  ...(o.end === null ? [] : [`until: ${o.end ?? inDays(7)}`]),
  ...(o.line === null ? [] : [`receipt_line: "${o.line ?? 'security-review: skipped (temp-HQ policy)'}"`]),
  'post_land_review:',
  '  scope: security-4',
  '  readback_max_h: 48',
  '  cc: OP',
].join('\n');

describe('security-review policy · parse', () => {
  // SECURITY-PRE-LAND-GATE-REMOVE (대표 12-07 21:5x · 12-13 08:0x): post-land is the standing rule — no date, no HQ condition, and the
  // reader's default for a missing / malformed file. Only an explicit `mode: blocking` brings the pre-land review back.
  test('the shipped file is the standing post-land rule (no until · no while) with the receipt line and the post-land block', () => {
    const p = loadSecurityReviewPolicy();
    expect([p.invalid, p.mode, p.while, p.standing, p.receiptLine]).toEqual([null, 'advisory', 'always', true, 'security-review: skipped (temp-HQ policy)']);
    expect(p.postLand).toEqual({ scope: 'security-4', readbackMaxH: 48, cc: 'OP' });
    expect(p.until).toBeNull();
    const far = new Date('2099-01-01T00:00:00Z');
    expect(securityReviewState(p, { now: far, hqTemporary: false }).advisory).toBe(true);
    expect(securityReviewState(p, { now: far, hqTemporary: null }).advisory).toBe(true);
  });
  test('missing / empty / garbage / unknown mode → the standing post-land rule, with the reason', () => {
    for (const [text, why] of [
      [null, 'policy file missing or empty'], ['', 'policy file missing or empty'], ['- a\n- b', 'policy is not a mapping'],
      [yamlWith({ mode: 'off' }), 'mode "off" is not blocking|advisory|post-land'],
      [yamlWith({ whileV: 'sometimes' }), 'while "sometimes" is not hq-temporary|always'],
      [yamlWith({ line: null }), 'advisory needs a receipt_line'],
    ] as const) {
      const p = parseSecurityReviewPolicy(text);
      expect([p.mode, p.standing, p.invalid]).toEqual(['advisory', true, why]);
      const s = securityReviewState(p, { now: NOW, hqTemporary: false });
      expect(s.advisory).toBe(true);
      expect(s.receiptLine).toBe('security-review: skipped (temp-HQ policy)');
      expect(s.why).toBe(`security-review post-land (standing · CEO 12-07) · policy ${why}`);
    }
    expect(securityReviewState(parseSecurityReviewPolicy(yamlWith({ mode: 'blocking' })), { now: NOW, hqTemporary: true }).advisory).toBe(false);
  });
  test('post-land ignores until and while (a past date never brings the pre-land review back)', () => {
    const p = parseSecurityReviewPolicy(yamlWith({ mode: 'post-land', whileV: 'hq-temporary', end: inDays(-30) }));
    expect([p.standing, p.until, p.invalid]).toEqual([true, null, null]);
    expect(securityReviewState(p, { now: NOW, hqTemporary: false }).advisory).toBe(true);
  });
  test('a missing policy file reads as the standing post-land rule', () => {
    const dir = mkdtempSync(join(tmpdir(), 'secrev-'));
    expect(loadSecurityReviewPolicy(join(dir, 'none.yaml')).standing).toBe(true);
    const f = join(dir, 'p.yaml'); writeFileSync(f, yamlWith({}));
    expect(loadSecurityReviewPolicy(f).mode).toBe('advisory');
  });
});

describe('security-review policy · state', () => {
  const p = parseSecurityReviewPolicy(yamlWith({}));
  test('advisory while the HQ is a temporary cloud HQ and the date holds', () => {
    const s = securityReviewState(p, { now: NOW, hqTemporary: true });
    expect([s.advisory, s.receiptLine]).toEqual([true, 'security-review: skipped (temp-HQ policy)']);
    expect(s.why.startsWith('security-review advisory until ')).toBe(true);
  });
  test('post-land and legacy advisory both work with while always and a local HQ', () => {
    for (const mode of ['post-land', 'advisory']) {
      const policy = parseSecurityReviewPolicy(yamlWith({ mode, whileV: 'always' }));
      expect(policy.mode).toBe('advisory');
      expect(securityReviewState(policy, { now: NOW, hqTemporary: false }).advisory).toBe(true);
    }
  });
  // SECURITY-PRE-LAND-GATE-REMOVE (대표 12-13 08:0x): a legacy advisory whose condition fails falls back to post-land, never blocking.
  test('HQ back on an office host, or unknown → the standing post-land rule (only mode blocking blocks)', () => {
    expect(securityReviewState(p, { now: NOW, hqTemporary: false })).toEqual({ advisory: true, why: 'security-review post-land (standing · CEO 12-07 · HQ is not a temporary cloud HQ)', receiptLine: 'security-review: skipped (temp-HQ policy)' });
    expect(securityReviewState(p, { now: NOW, hqTemporary: null }).why).toBe('security-review post-land (standing · CEO 12-07 · HQ host unknown)');
  });
  test('past the date → post-land · no date → post-land · while always ignores the HQ · mode blocking blocks', () => {
    const past = parseSecurityReviewPolicy(yamlWith({ end: inDays(-1) }));
    expect(securityReviewState(past, { now: NOW, hqTemporary: true }).advisory).toBe(true);
    expect(securityReviewState(past, { now: NOW, hqTemporary: true }).why.startsWith('security-review post-land (standing · CEO 12-07 · advisory period ended ')).toBe(true);
    expect(securityReviewState(parseSecurityReviewPolicy(yamlWith({ end: null })), { now: NOW, hqTemporary: true }).why).toBe('security-review post-land (standing · CEO 12-07 · advisory without a valid until)');
    expect(securityReviewState(parseSecurityReviewPolicy(yamlWith({ whileV: 'always' })), { now: NOW, hqTemporary: false }).advisory).toBe(true);
    expect(securityReviewState(parseSecurityReviewPolicy(yamlWith({ mode: 'blocking' })), { now: NOW, hqTemporary: true }).why).toBe('security-review blocking (mode blocking)');
  });
  test('hq temporary = an hq host of the resource facts is paid', () => {
    const h = (host: string, hq: boolean, paid: boolean) => ({ host, hq, paid }) as never;
    expect(hqIsTemporary({ hosts: [h('cloud-a', true, true), h('office-a', false, false)] })).toBe(true);
    expect(hqIsTemporary({ hosts: [h('cloud-a', false, true), h('office-a', true, false)] })).toBe(false);
    expect(hqIsTemporary({ hosts: [h('office-a', false, false)] })).toBeNull();
  });
});

describe('decide · security-4 under the switch', () => {
  const pr = { number: 40001, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN' as const, title: 't', author: 'TC', files: ['src/oauth/refresh.ts'] };
  const receipt = { dir: '/r/40001-aaaaaaaaaaaa-hostx', head: 'a'.repeat(40), host: 'hostx', focused: ['src/x.test.ts'], rawDir: '/raw' };
  const ORG = join(mkdtempSync(join(tmpdir(), 'secrev-org-')), 'federation.yaml');
  writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
  const facts = (o: Partial<Facts> = {}): Facts => ({ org: { path: ORG }, pr, receipt, olderReceiptHead: null, focused: { pass: 9, fail: 0 }, hold: null, security: [], landedBefore: false, ...o });
  const on = { advisory: true, why: 'security-review advisory until X · temp HQ', receiptLine: 'security-review: skipped (temp-HQ policy)' };
  const off = { advisory: false, why: 'security-review blocking (HQ is not a temporary cloud HQ)', receiptLine: 'security-review: skipped (temp-HQ policy)' };

  test('advisory: no review on file → land, the why carries the receipt line', () => {
    const policy = loadSecurityReviewPolicy();
    const securityReview = securityReviewState(policy, { now: new Date('2026-12-07T12:48:00Z'), hqTemporary: false });
    const d = decide(facts({ securityReview }));
    expect(d.action).toBe('land');
    expect(d.why).toContain('security-review: skipped (temp-HQ policy)');
    expect(d.why).toContain('security-4 auth:src/oauth/refresh.ts · terra none');
  });
  test('blocking / absent: the standing wait review-required', () => {
    expect(decide(facts({ securityReview: off })).cls).toBe('review-required');
    expect(decide(facts()).cls).toBe('review-required');
  });
  // SECURITY-REVIEW-POST-LAND-ALIGN (대표 12-09 14:5x): replaces «advisory never skips a known defect» — post-land, a security finding
  // lands with the receipt line (→ security FU by score in the post-land window); a functional mustFix still refuses.
  test('post-land: security finding → land with the receipt line · blocking: refuse · functional mustFix → refuse', () => {
    for (const o of [{ terra: { verdict: 'fail', securityFindings: ['secret-leak:x'] } }, { security: ['auth:y'] }]) {
      const d = decide(facts({ securityReview: on, ...o }));
      expect([d.action, d.why.includes(on.receiptLine)]).toEqual(['land', true]);
      expect(decide(facts({ securityReview: off, ...o })).cls).toBe('security-finding');
    }
    expect(decide(facts({ securityReview: on, terra: { verdict: 'fail', securityFindings: [], mustFix: ['broken render'] } })).cls).toBe('review-must-fix');
  });
  test('advisory with a clear review on file lands without the skip line', () => {
    const d = decide(facts({ securityReview: on, terra: { verdict: 'pass', securityFindings: [] } }));
    expect([d.action, d.why.includes('skipped (temp-HQ policy)'), d.why.includes('security-4 terra pass')]).toEqual(['land', false, true]);
  });
  test('a non-security-4 PR is untouched by the switch', () => {
    const d = decide(facts({ pr: { ...pr, files: ['src/x.ts'] }, securityReview: on }));
    expect([d.action, d.why.includes('skipped')]).toEqual(['land', false]);
  });
});

describe('planPostLandReviews', () => {
  const H = 'b'.repeat(40);
  const line = 'security-review: skipped (temp-HQ policy)';
  const r = (o: Partial<LedgerRow>): LedgerRow => ({ at: '2026-12-03T10:00:00.000Z', pr: 50001, head: H, mode: 'live', event: 'decision', ...o });
  const nowMs = Date.parse('2026-12-03T12:00:00Z');
  test('a landed row with the line and no queue row → queue once', () => {
    const rows = [r({ event: 'landed', why: `x · ${line} (y)` }), r({ event: 'landed', pr: 50002, why: 'plain land' })];
    expect(planPostLandReviews(rows, { receiptLine: line, nowMs, readbackMaxH: 48 })).toEqual({ queue: [{ pr: 50001, head: H, why: `x · ${line} (y)` }], pending: 0, verdicts: [] });
    const queued = [...rows, r({ event: 'post-land-review', why: 'queued rv-1 · scope security-4' })];
    expect(planPostLandReviews(queued, { receiptLine: line, nowMs, readbackMaxH: 48 }).queue).toEqual([]);
  });
  test('a failed queue row is retried', () => {
    const rows = [r({ event: 'landed', why: line }), r({ event: 'post-land-review', why: 'queue failed — retried next tick' })];
    expect(planPostLandReviews(rows, { receiptLine: line, nowMs, readbackMaxH: 48 }).queue).toEqual([{ pr: 50001, head: H, why: line }]);
  });
  test('readback: security finding → security FU · other verdict → clear · nothing past the window → overdue (once)', () => {
    const rows = [r({ event: 'landed', why: line }), r({ event: 'post-land-review', why: 'queued rv-1' })];
    const securityFu = planPostLandReviews(rows, { receiptLine: line, nowMs, readbackMaxH: 48, terra: () => ({ verdict: 'FAIL', securityFindings: ['secret-leak:token printed'] }) });
    expect(securityFu.verdicts).toEqual([{ pr: 50001, head: H, kind: 'security-fu', score: 1, classes: ['secret'] }]);
    const clear = planPostLandReviews(rows, { receiptLine: line, nowMs, readbackMaxH: 48, terra: () => ({ verdict: 'WARN', securityFindings: [] }) });
    expect(clear.verdicts).toEqual([{ pr: 50001, head: H, kind: 'clear', detail: 'verdict warn · score 0' }]);
    expect(planPostLandReviews(rows, { receiptLine: line, nowMs, readbackMaxH: 48, terra: () => null }).verdicts).toEqual([]);
    const late = Date.parse('2026-12-05T11:00:00Z');
    expect(planPostLandReviews(rows, { receiptLine: line, nowMs: late, readbackMaxH: 48, terra: () => null }).verdicts.map(v => v.kind)).toEqual(['overdue']);
    const carded = [...rows, r({ event: 'post-land-reviewed', why: 'overdue · no review on file' })];
    expect(planPostLandReviews(carded, { receiptLine: line, nowMs: late, readbackMaxH: 48, terra: () => null }).verdicts).toEqual([]);
    const closed = [...rows, r({ event: 'post-land-reviewed', why: 'clear · verdict pass' })];
    expect(planPostLandReviews(closed, { receiptLine: line, nowMs, readbackMaxH: 48, terra: () => ({ verdict: 'fail', securityFindings: ['x'] }) }).verdicts).toEqual([]);
  });
});
