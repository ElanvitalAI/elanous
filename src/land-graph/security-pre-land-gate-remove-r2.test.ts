// SECURITY-PRE-LAND-GATE-REMOVE · terra r2 (#45932 @8196d5f940eb) core scenes — each through the real door it names:
//   PRE-SIGN-INDEPENDENT-PATH   a file only in `pre_sign_paths` (not in always_crown_paths) still asks the Crown before landing
//   POST-LAND-WAIVER-OP-NOTICE  a post-land delegated waiver of a security-touching PR still queues and delivers ONE OP notice
//   UNKNOWN-SECURITY-FU-CLASS   an FU with no readable security-4 class opens no cell with a guessed class (one «unclassified» row)
//   MALFORMED-MODE-DEFAULTS     an unknown mode / bad `while` / advisory without a receipt line keep 48 h · cc OP
//   MERGED-PR-FU-LOOKUP         the live landed-PR door reads a MERGED PR (prNow's open snapshot cannot) · not merged = null
// No shadow mode. Expected values are independent literals.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../decisions/decision-ledger.js';
import { landedPrFromGh } from '../cli/land-graph-cli.js';
import { readLedger, tickLand, type LandDeps, type PrInfo } from './land-graph.js';
import { appendSecurityFu, loadSecurityFuPolicy } from './post-land-security-fu.js';
import { loadRepairCellPolicy } from './repair-cell.js';
import { parseReviewHoldPolicy, readReviewWaivers, reviewAdmission } from './review-hold.js';
import { parseReviewWaiverPolicy, readAudit, runReviewWaiver, type ReviewWaiverPorts } from './review-waiver.js';
import { loadSecurityReviewPolicy, parseSecurityReviewPolicy } from './security-review-policy.js';
import { HOLD_TEXT, policyText } from '../ux-sim/sim-world/judge/review-waiver-collect-prefilter.js';
import { SEC4_RULE_TEXT } from '../ux-sim/sim-world/judge/review-waiver-sec4-edge.js';

const H = (c: string) => c.repeat(40);
const NOW = new Date('2026-12-13T05:00:00Z');
const FAIL_AT = '2026-12-13T04:00:00Z';

describe('terra 45932 r2 · review-waiver post-land', () => {
  const run = async (files: Record<number, string[]>, securityFindings: (n: number) => string[]) => {
    const root = mkdtempSync(join(tmpdir(), 'sec-r2-waiver-'));
    const text = `${policyText(new Date(NOW.getTime() + 30 * 86_400_000).toISOString())}${SEC4_RULE_TEXT}`
      .replace('  notice_to: OP\n', () => "  pre_sign_paths: ['^graphs/policies/only-presign\\.yaml$']\n  notice_to: OP\n")
      .replace('classes: { over-strict: Overly strict }', 'classes: { over-strict: Overly strict, out-of-scope: Out of scope }');
    const policy = parseReviewWaiverPolicy(text);
    const hold = parseReviewHoldPolicy(HOLD_TEXT, { delegationsText: text });
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => NOW, resolveVersion: () => ({ released: '0.4.12', dev: '0.4.13-dev.0' }) as never });
    const prs: PrInfo[] = Object.keys(files).map(Number).map(n => ({ number: n, head: H('a'), base: 'main', draft: false, state: 'OPEN', title: `sim ${n}`, author: 'SIM', files: files[n]! }));
    const notices: { to: string; text: string }[] = [];
    const MUST = ['a timing nit on the retry loop'];
    const ports: ReviewWaiverPorts = {
      now: () => NOW, stateRoot: root, clock: () => 0,
      listPrs: async () => prs, hasFail: () => true,
      admission: (p) => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
        pregateSecurity: { status: 'GREEN', candidates: 0 }, reviews: [{ head: p.head, verdict: 'FAIL', reviewer: 'gpt-6.1-terra', at: FAIL_AT }],
        waivers: readReviewWaivers(root, hold, p.number), carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }) }, hold),
      pregate: (p) => ({ status: 'GREEN', head: p.head, carried: false }),
      review: (n) => ({ securityFindings: securityFindings(n), mustFix: MUST, reviewer: 'gpt-6.1-terra', failAt: FAIL_AT }),
      securityPathContact: (p) => p.files.some(f => /^src\/(shell-primitive|secret)\//.test(f)),
      securityPostLand: () => true,
      comments: async (n) => [{ at: '2026-12-13T04:10:00Z', author: 'claude-op', url: `https://example.test/pull/${n}#c`, text: '[review-over-strict]\n1. [over-strict] retry timing is robustness only' }],
      comment: async () => true, prState: async () => 'OPEN',
      prNow: async (n) => prs.find(p => p.number === n) ?? null,
      prUrl: (n) => `https://example.test/pull/${n}`, diffStats: () => '1 file changed',
      ledger, cardMessage: () => null, cardStatus: () => {}, crownIds: () => ['1'],
      sendBack: async () => ({ mailed: true, commented: true }), digest: async () => true,
      reviewHoldPolicy: () => hold, callLLM: null, sec4Llm: () => null,
      notice: (to, t) => { notices.push({ to, text: t }); },
    };
    try {
      await runReviewWaiver(ports, policy, { root: join(root, 'graph-state') });
      const cards = ledger.list({ status: 'all' });
      const nums = prs.map(p => p.number);
      const waivedBy = new Map(nums.map(n => [n, readReviewWaivers(root, hold, n).length]));
      const cardedBy = new Map(nums.map(n => [n, cards.some(e => e.refs?.includes(`pr:${n}`))]));
      return { waived: (n: number) => waivedBy.get(n) ?? 0, carded: (n: number) => cardedBy.get(n) ?? false, notices, audit: readAudit(root, policy) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  };

  test('PRE-SIGN-INDEPENDENT-PATH: a file only in pre_sign_paths → no waiver · one Crown card', async () => {
    const r = await run({ 71001: ['graphs/policies/only-presign.yaml'] }, () => []);
    expect([r.waived(71001), r.carded(71001)]).toEqual([0, true]);
  });

  test('POST-LAND-WAIVER-OP-NOTICE: a security-4 path with a security finding is waived post-land AND OP gets exactly one notice', async () => {
    const r = await run({ 71002: ['src/shell-primitive/run.ts'] }, () => ['remote-exec: argv from an unvalidated title']);
    expect(r.waived(71002)).toBe(1);
    expect(r.notices.filter(x => x.to === 'OP' && x.text.includes('#71002')).length).toBe(1);
    expect(r.audit.some(a => a.pr === 71002 && a.outcome === 'sec4-notice-sent')).toBe(true);
  });

  test('POST-LAND-WAIVER-OP-NOTICE: a PR with no security contact is waived without an OP notice', async () => {
    const r = await run({ 71003: ['src/list/paging.ts'] }, () => []);
    expect([r.waived(71003), r.notices.length]).toEqual([1, 0]);
  });
});

describe('terra 45932 r2 · UNKNOWN-SECURITY-FU-CLASS', () => {
  test('an FU row whose class is unreadable opens no cell (no guessed authz) · one unclassified row · no retry spin', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sec-r2-unknown-'));
    try {
      const sec = loadSecurityReviewPolicy();
      const fu = loadSecurityFuPolicy();
      const pr: PrInfo = { number: 71010, head: H('d'), base: 'main', draft: false, state: 'MERGED', title: 'x', author: 'HAND-SIM', files: ['src/list/paging.ts'] };
      appendSecurityFu(root, { at: NOW.toISOString(), pr: pr.number, head: pr.head, score: 1, findingsRef: 'r', owner: fu.fuOwner, cc: 'OP', state: 'open', source: 'review', classes: [], author: 'HAND-SIM' }, fu.ledger);
      const cells: unknown[] = [];
      const d: LandDeps = {
        now: () => NOW, stateRoot: root, mode: 'live', slots: 1, listPrs: async () => [],
        prNow: async () => null, landedPr: async n => (n === pr.number ? pr : null),
        receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 0, fail: 0 }), security: () => [], terra: () => null,
        postLandReadback: () => null, postLandPolicy: { ...sec.postLand, receiptLine: sec.receiptLine },
        postLandWindow: () => false,
        repairCell: { policy: () => loadRepairCellPolicy(), board: () => ({ version: '0.4.13', ids: new Set<string>() }), add: (_v, input) => { cells.push(input); } },
        land: async () => ({ rc: 1, text: '' }), post: () => {}, record: () => {},
      } as LandDeps;
      await tickLand(d);
      await tickLand(d);
      const rows = readLedger(root).filter(r => r.pr === pr.number);
      expect(cells.length).toBe(0);
      expect(rows.filter(r => r.event === 'post-land-security-fu-cell-unclassified').length).toBe(1);
      expect(rows.some(r => r.event === 'post-land-security-fu-cell')).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('terra 45932 r2 · MALFORMED-MODE-DEFAULTS', () => {
  for (const [name, yaml] of [
    ['unknown mode', 'version: 1\nmode: sometimes\nreceipt_line: "x"\n'],
    ['bad while', 'version: 1\nmode: advisory\nwhile: never\nuntil: "2099-01-01T00:00:00Z"\nreceipt_line: "x"\n'],
    ['advisory without receipt_line', 'version: 1\nmode: advisory\nuntil: "2099-01-01T00:00:00Z"\n'],
  ] as const) {
    test(`${name} → standing post-land with 48 h · cc OP and the reason named`, () => {
      const p = parseSecurityReviewPolicy(yaml);
      expect([p.standing, p.postLand.readbackMaxH, p.postLand.cc, p.invalid !== null]).toEqual([true, 48, 'OP', true]); // 출처: docs/conductor/SECURITY-REVIEW-POLICY (48 h standing readback)
    });
  }
});

describe('terra 45932 r2 · MERGED-PR-FU-LOOKUP (live landed-PR door)', () => {
  const merged = { number: 71020, headRefOid: H('e'), baseRefName: 'main', isDraft: false, state: 'MERGED', title: 't', author: { login: 'x' },
    files: [{ path: 'src/secret/vault.ts' }], headRefName: 'OP/x', body: '', labels: [], mergedAt: '2026-12-13T04:00:00Z' };
  test('a MERGED PR → its files ⊕ mergedAt · an OPEN one or an unreadable call → null', () => {
    const p = landedPrFromGh(71020, () => merged, { x: 'HAND-SIM' });
    expect([p?.state, p?.files, p?.author, p?.mergedAt]).toEqual(['MERGED', ['src/secret/vault.ts'], 'HAND-SIM', '2026-12-13T04:00:00Z']);
    expect(landedPrFromGh(71020, () => ({ ...merged, state: 'OPEN' }))).toBeNull();
    expect(landedPrFromGh(71020, () => { throw new Error('gh refused'); })).toBeNull();
  });
});
