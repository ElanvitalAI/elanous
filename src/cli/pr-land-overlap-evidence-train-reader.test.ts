// REVIEW-ONE-READER-PR-LAND — `pr land`'s review evidence asks the train's review reader (the computation `eln land review-gate`
// prints) only when a review file misses the verdict / must-fix contract; only `admit: true` passes (fail closed otherwise).
import { describe, expect, spyOn, test } from 'bun:test';
import { debug } from '../debug/log.js';
import { verifyAllSameHeadReviews, verifyOverlapEvidence, type TrainReviewAdmission } from './pr-land-overlap-evidence.js';
import type { CmdRunner } from '../autopilot/pr-manager.js';

const HEAD = '0123456789abcdef0123456789abcdef01234567';
const PR = 46280;
const DIR = '/state/review-results';
const FILE = `${DIR}/OP-${PR}-${HEAD.slice(0, 12)}.json`;
const record = (over: Record<string, unknown>) => JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, verdict: 'pass', mustFix: [], ...over });

type Answer = ReturnType<TrainReviewAdmission>;
function port(answer: Answer | (() => Answer)) {
  const calls: Array<{ pr: number; head: string }> = [];
  const fn: TrainReviewAdmission = (pr, head) => { calls.push({ pr, head }); return typeof answer === 'function' ? answer() : answer; };
  return { fn, calls };
}

/** The no-evidence path (`verifyAllSameHeadReviews` · ancestor-auto / virtual-rebase) over one same-head review file. */
function allSameHead(text: string, trainReviewAdmission?: TrainReviewAdmission) {
  return verifyAllSameHeadReviews({
    pr: PR, expectedHead: HEAD, reviewResultsDir: DIR, listDir: () => [FILE.slice(DIR.length + 1)],
    readFile: (path) => { if (path !== FILE) throw new Error(`unexpected read ${path}`); return text; },
    ...(trainReviewAdmission ? { trainReviewAdmission } : {}),
  });
}

/** The evidence path (`verifyOverlapEvidence` · already-ancestor) — the selected review is the same file. */
function withEvidence(text: string, trainReviewAdmission?: TrainReviewAdmission) {
  const run: CmdRunner = () => ({ ok: true, out: '', err: '' });
  return verifyOverlapEvidence({
    evidencePath: '/evidence.json', pr: PR, expectedHead: HEAD, remote: 'origin', branch: 'main', cwd: '/repo', run,
    reviewResultsDir: DIR, listDir: () => [FILE.slice(DIR.length + 1)], reviewMtime: () => 1, reviewRealPath: (path) => path,
    readFile: (path) => path === '/evidence.json' ? JSON.stringify({ pr: PR, head: HEAD, reviewResult: FILE }) : path === FILE ? text
      : (() => { throw new Error(`unexpected read ${path}`); })(),
    overlappingLandings: ['abcdef1234567'],
    ...(trainReviewAdmission ? { trainReviewAdmission } : {}),
  });
}

const ADMIT_CLEAR: Answer = { admit: true, via: 'clear', why: 'review pass by terra on this head' };
const ADMIT_FAIL0: Answer = { admit: true, via: 'clear', why: 'review fail (security-4 findings 0 · non-blocking · must 2 → FU on the review ledger)' };
const REFUSE: Answer = { admit: false, cls: 'review-fail', why: 'review fail by terra on this head — blocks until a new PR-own diff clears' };

describe('REVIEW-ONE-READER-PR-LAND — checkReview asks the train reader at the verdict / must-fix contract', () => {
  test('(a) verdict fail · security 0 · train admits → ok with the admission observed', () => {
    const p = port(ADMIT_FAIL0);
    const text = record({ verdict: 'fail', mustFix: ['edge: rename', 'edge: doc'], securityFindings: [] });
    expect(allSameHead(text, p.fn)).toEqual({ ok: true, reviewResult: FILE, reviewAdmission: { via: 'clear', why: ADMIT_FAIL0!.why } });
    expect(withEvidence(text, p.fn)).toEqual({ ok: true, mode: 'already-ancestor', reviewResult: FILE, reviewAdmission: { via: 'clear', why: ADMIT_FAIL0!.why } });
    expect(p.calls.every((c) => c.pr === PR && c.head === HEAD)).toBe(true);
  });

  test('(b) #46280 shape — verdict pass · must-fix 1 · train admits → ok', () => {
    const p = port(ADMIT_CLEAR);
    const text = record({ mustFix: ['core: tighten the guard'] });
    expect(allSameHead(text)).toEqual({ ok: false, reason: 'review-must-fix-1' }); // today's door without the reader
    expect(allSameHead(text, p.fn)).toMatchObject({ ok: true, reviewAdmission: { via: 'clear' } });
    expect(withEvidence(text, p.fn)).toMatchObject({ ok: true, mode: 'already-ancestor', reviewAdmission: { via: 'clear' } });
  });

  test('(c) train refuses → the contract refusal stays exactly as before', () => {
    const p = port(REFUSE);
    expect(allSameHead(record({ verdict: 'fail', mustFix: ['x'] }), p.fn)).toEqual({ ok: false, reason: 'review-verdict-fail' });
    expect(allSameHead(record({ mustFix: ['x', 'y'] }), p.fn)).toEqual({ ok: false, reason: 'review-must-fix-2' });
    expect(withEvidence(record({ mustFix: ['x'] }), p.fn)).toEqual({ ok: false, reason: 'review-must-fix-1' });
    expect(p.calls.length).toBe(3);
  });

  test('(d) no port · null (unmeasured) · a throw · a non-true admit → fail closed with the contract refusal', () => {
    const text = record({ verdict: 'fail', mustFix: ['x'] });
    expect(allSameHead(text)).toEqual({ ok: false, reason: 'review-verdict-fail' });
    expect(allSameHead(text, port(null).fn)).toEqual({ ok: false, reason: 'review-verdict-fail' });
    expect(allSameHead(text, port(() => { throw new Error('train state unreadable'); }).fn)).toEqual({ ok: false, reason: 'review-verdict-fail' });
    expect(allSameHead(text, port({ admit: 'yes', why: 'x' } as unknown as Answer).fn)).toEqual({ ok: false, reason: 'review-verdict-fail' });
    expect(withEvidence(text, port(null).fn)).toEqual({ ok: false, reason: 'review-verdict-fail' });
  });

  test('(e) a review-error file is refused before the reader is asked, even when the train admits', () => {
    const p = port(ADMIT_CLEAR);
    const text = JSON.stringify({ pr: PR, headCommit: HEAD, error: 'review backend timed out' });
    expect(withEvidence(text, p.fn)).toEqual({ ok: false, reason: 'review-error' });
    expect(allSameHead(text, p.fn)).toEqual({ ok: false, reason: 'review-error' });
    expect(p.calls.length).toBe(0);
  });

  test('integrity checks run first: not-reviewed · invalid · head mismatch never reach the reader', () => {
    const p = port(ADMIT_CLEAR);
    expect(allSameHead(record({ reviewed: false, verdict: 'fail', mustFix: ['x'] }), p.fn)).toEqual({ ok: false, reason: 'review-not-reviewed' });
    expect(allSameHead(record({ invalid: true, invalidReason: 'glm-fallback', verdict: 'fail', mustFix: ['x'] }), p.fn)).toMatchObject({ ok: false });
    expect(allSameHead(record({ headCommit: 'f'.repeat(40), verdict: 'fail', mustFix: ['x'] }), p.fn)).toEqual({ ok: false, reason: 'review-head-mismatch' });
    expect(p.calls.length).toBe(0);
  });

  test('a contract-clean review never asks the reader (pass · must-fix 0 stays the cheap path)', () => {
    const p = port(REFUSE);
    expect(allSameHead(record({}), p.fn)).toEqual({ ok: true, reviewResult: FILE });
    expect(p.calls.length).toBe(0);
  });

  test('each ask leaves one observation row (decision · contract · via · why)', () => {
    const rows: Array<Record<string, unknown>> = [];
    const log = spyOn(debug, 'log').mockImplementation((category, event, data) => {
      if (category === 'pr.land' && event === 'review-train-admission') rows.push(data as Record<string, unknown>);
    });
    try {
      allSameHead(record({ mustFix: ['x'] }), port(ADMIT_CLEAR).fn);
      allSameHead(record({ verdict: 'fail', mustFix: ['x'] }), port(REFUSE).fn);
      allSameHead(record({ verdict: 'fail', mustFix: ['x'] }), port(null).fn);
    } finally { log.mockRestore(); }
    expect(rows.map((r) => [r.decision, r.contract, r.via, r.cls])).toEqual([
      ['admitted', 'review-must-fix-1', 'clear', null],
      ['refused', 'review-verdict-fail', null, 'review-fail'],
      ['unmeasured', 'review-verdict-fail', null, null],
    ]);
  });
});
