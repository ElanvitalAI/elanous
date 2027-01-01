import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadReviewTriagePolicy } from '../../land-graph/review-finding-triage.js';
import {
  evaluateRound1, findR1, gateLaterRound, groupCoreFindings, loadR1EvalPolicy, openR1Core, parseR1EvalPolicy, r1Status, readPrReviewRows, rejectComment,
  renderR1Eval, renderSplitFirstAdvice, REVIEW_R1_EVAL_POLICY_FILE, sameClaimWith, writeR1Status, type LedgerRow,
} from './r1-eval.js';
import { readFileSync } from 'node:fs';

const t = loadReviewTriagePolicy();
const p = loadR1EvalPolicy();
const sceneOf = (text: string) => `review-edge-${text.length}`;
const same = sameClaimWith(p, t);
const CORE1 = '두 틱이 동시에 실행되어 같은 칸을 중복 실행한다';
const CORE2 = '재시작 뒤 대기 파일이 덮어써져 이전 결과가 유실된다';
const SCENE = '장면을 추가해 재시작 경로를 확인해야 한다';
const REJECT = 'README 문구가 바뀐 동작을 설명하지 않는다';
// The rest of a big goal (scope-split → cell). Not an unwired claim: «운영 경로에 연결되지 않는다» is core since #46224
// (review-finding-triage.yaml · unwired = this PR's defect, never a split).
const CELL = '나머지 하위 목표는 구현되지 않았다';
const SECRET = '비밀 값이 로그에 평문으로 남는다';

describe('review-r1-eval policy', () => {
  test('the shipped policy loads · round cap is a policy value', () => {
    expect(p.enabled).toBe(true);
    expect(p.roundCap).toBeGreaterThanOrEqual(1);
    expect(p.dispositions.core).toBe('fix');
    expect(p.dispositions.edge).toBe('reject');
  });
  test('a security class as an r1 core is refused at load (security-4 is post-land)', () => {
    const text = readFileSync(REVIEW_R1_EVAL_POLICY_FILE, 'utf8').replace('security-post: post-land', 'security-post: fix');
    expect(() => parseR1EvalPolicy(text)).toThrow(/security/);
  });
  test('an edge disposition of `fix` is refused (only an r1 core is fixed)', () => {
    const text = readFileSync(REVIEW_R1_EVAL_POLICY_FILE, 'utf8').replace('late_blocking: scene', 'late_blocking: fix');
    expect(() => parseR1EvalPolicy(text)).toThrow(/late_blocking/);
  });
});

describe('evaluateRound1 — once, on the first FAIL', () => {
  const r1 = evaluateRound1({ pr: 1, head: 'a'.repeat(40), at: '2026-12-14T10:00:00Z', mustFix: [CORE1, CORE2, SCENE, REJECT, CELL, SECRET], sceneOf }, t, p);
  test('core = the blocking class only · every other finding is an edge with its disposition', () => {
    expect(r1.core.map(c => c.text)).toEqual([CORE1, CORE2]);
    const by = Object.fromEntries(r1.edges.map(e => [e.text, e.disposition]));
    expect(by).toEqual({ [SCENE]: 'scene', [REJECT]: 'reject', [CELL]: 'cell', [SECRET]: 'post-land' });
    expect(r1.edges.find(e => e.text === SCENE)?.scene).toEqual({ id: sceneOf(SCENE), status: 'planned' });
    expect(r1.edges.find(e => e.text === REJECT)?.reason).toContain('over-strict');
    expect(r1.counts).toMatchObject({ core: 2, scene: 1, reject: 1, cell: 1, 'post-land': 1 });
  });
  test('a rejected edge gets one PR comment line with the reason', () => {
    const c = rejectComment(r1)!;
    expect(c.split('\n')).toHaveLength(2);
    expect(c).toContain('[over-strict]');
    expect(c).toContain(REJECT);
  });
  test('a core that conflicts with an existing test asks for a requirement decision', () => {
    const e = evaluateRound1({ pr: 2, head: 'b'.repeat(40), at: '2026-12-14T10:00:00Z',
      mustFix: ['#45580 시험(Running 에 묶이지 않음)과 충돌한다 — 상태 전이가 깨진다'], sceneOf }, t, p);
    expect(e.core).toHaveLength(1);
    expect(e.core[0]!.requirementReview).toBe(true);
    expect(e.counts.requirement).toBe(1);
  });
  test('a reviewer-labelled edge never becomes an r1 core', () => {
    const e = evaluateRound1({ pr: 3, head: 'c'.repeat(40), at: '2026-12-14T10:00:00Z', mustFix: [], shouldFix: [CORE1, REJECT], sceneOf }, t, p);
    expect(e.core).toHaveLength(0);
    expect(e.edges.map(x => [x.disposition, x.source])).toEqual([['scene', 'should'], ['reject', 'should']]);
  });
});

describe('gateLaterRound — no reclassification of r1', () => {
  const r1 = evaluateRound1({ pr: 1, head: 'a'.repeat(40), at: '2026-12-14T10:00:00Z', mustFix: [CORE1, CORE2, REJECT], sceneOf }, t, p);
  test('an open r1 core blocks · a new finding never does', () => {
    const g = gateLaterRound(r1, [`앞 지적(직전 head must #2): ${CORE2} — 근거: x.ts:3`, '새 경로에서 다른 응답이 유실된다'], same, t, p, sceneOf);
    expect(g.blocking).toHaveLength(1);
    expect(g.open).toEqual([CORE2]);
    expect(g.closed).toEqual([CORE1]);
    expect(g.late).toHaveLength(1);
    // A blocking class raised late is an edge proved by a scene — never another round.
    expect(g.late[0]!.disposition).toBe('scene');
  });
  test('every r1 core closed → nothing blocks (late edges only)', () => {
    const g = gateLaterRound(r1, [REJECT, '[NEW-CORRECTNESS] 다른 파일이 덮어써진다'], same, t, p, sceneOf);
    expect(g.blocking).toEqual([]);
    expect(g.open).toEqual([]);
    expect(g.late.map(x => x.disposition).sort()).toEqual(['reject', 'scene']);
  });
  test('a closed r1 core that comes back blocks again (regression)', () => {
    const g = gateLaterRound(r1, [CORE1], same, t, p, sceneOf);
    expect(g.blocking).toEqual([CORE1]);
  });
});

describe('saved rows → r1 · open cores', () => {
  const root = mkdtempSync(join(tmpdir(), 'r1-eval-rows-'));
  const dir = join(root, 'review-results');
  mkdirSync(dir, { recursive: true });
  const row = (head: string, at: string, extra: Record<string, unknown>) =>
    writeFileSync(join(dir, `pr-7-${head.slice(0, 12)}.json`), JSON.stringify({ pr: 7, reviewed: true, headCommit: head, at, ...extra }));
  test('a FAIL saved before the door is never re-evaluated (old cap release) · the saved evaluation is the r1 · a gated row carries its open list', () => {
    row('a'.repeat(40), '2026-12-14T10:00:00Z', { verdict: 'fail', mustFix: [CORE1, REJECT] });
    expect(findR1(readPrReviewRows(7, root))).toBeNull();
    const r1Eval = evaluateRound1({ pr: 7, head: 'b'.repeat(40), at: '2026-12-14T10:10:00Z', mustFix: [CORE1, REJECT], sceneOf }, t, p);
    row('b'.repeat(40), '2026-12-14T10:10:00Z', { verdict: 'fail', mustFix: [CORE1], r1Eval });
    let rows = readPrReviewRows(7, root);
    const found = findR1(rows)!;
    expect(found.row.head).toBe('b'.repeat(40));
    expect(openR1Core(rows, found, same)).toEqual([CORE1]);
    row('c'.repeat(40), '2026-12-14T10:20:00Z', { verdict: 'pass', modelVerdict: 'fail', mustFix: [], r1Eval, r1Gate: { open: [] } });
    rows = readPrReviewRows(7, root);
    expect(findR1(rows)!.row.head).toBe('b'.repeat(40));
    expect(openR1Core(rows, found, same)).toEqual([]);
  });
  test('a land ledger tail that starts after the window start is unmeasured (null), never 0', () => {
    const land = join(root, p.metric.landLedger);
    mkdirSync(join(land, '..'), { recursive: true });
    const now = new Date();
    const recent = (k: number) => JSON.stringify({ at: new Date(now.getTime() - k * 1000).toISOString(), event: 'decision', action: 'land', pr: k, head: 'h' });
    writeFileSync(land, `${Array.from({ length: 50 }, (_, k) => recent(50 - k)).join('\n')}\n`);
    const small = { ...p, metric: { ...p.metric, landLedgerTailBytes: 300 } };
    expect(writeR1Status(root, small, now).pre_land_security_waits).toBeNull();
    expect(writeR1Status(root, p, now).pre_land_security_waits).toBe(0);
    rmSync(root, { recursive: true, force: true });
  });
});

describe('r1Status — the directive sweep reads it', () => {
  const now = new Date('2026-12-14T12:00:00Z');
  const rows: LedgerRow[] = [
    { at: '2026-12-14T10:00:00Z', kind: 'r1-eval', pr: 1, head: 'a', counts: { core: 2, scene: 1, reject: 2 }, splitSuggested: false, source: 'saved' },
    { at: '2026-12-14T10:00:00Z', kind: 'round', pr: 1, head: 'a', modelVerdict: 'fail', verdict: 'fail', gated: false, open: 2 },
    { at: '2026-12-14T10:30:00Z', kind: 'round', pr: 1, head: 'b', modelVerdict: 'fail', verdict: 'pass', gated: true, open: 0, late: 1 },
    { at: '2026-12-14T10:00:00Z', kind: 'round', pr: 2, head: 'x', modelVerdict: 'fail', verdict: 'fail', gated: false },
    { at: '2026-12-14T10:10:00Z', kind: 'round', pr: 2, head: 'y', modelVerdict: 'fail', verdict: 'fail', gated: true, open: 1 },
    { at: '2026-12-14T10:20:00Z', kind: 'round', pr: 2, head: 'z', modelVerdict: 'fail', verdict: 'fail', gated: true, open: 1 },
    { at: '2026-12-14T10:40:00Z', kind: 'round', pr: 2, head: 'w', modelVerdict: 'pass', verdict: 'pass', gated: true, open: 0 },
    { at: '2026-12-01T10:00:00Z', kind: 'round', pr: 3, head: 'old', modelVerdict: 'fail', verdict: 'fail', gated: false },
  ];
  test('a PR let through with an open edge («warn») counts as cleared; one that still fails does not', () => {
    const warned: LedgerRow[] = [...rows,
      { at: '2026-12-14T10:00:00Z', kind: 'round', pr: 4, head: 'e', modelVerdict: 'fail', verdict: 'fail', gated: false },
      { at: '2026-12-14T10:30:00Z', kind: 'round', pr: 4, head: 'f', modelVerdict: 'fail', verdict: 'warn', gated: true, open: 0, late: 1 },
      { at: '2026-12-14T10:30:00Z', kind: 'round', pr: 5, head: 'g', modelVerdict: 'fail', verdict: 'fail', gated: false }];
    expect(r1Status(warned, p, now, null).cleared_prs).toBe(3);
  });
  test('FAIL rounds p90 over cleared PRs · edge reject ratio · land stats', () => {
    const land = [
      { at: '2026-12-14T10:31:00Z', event: 'decision', action: 'refuse', cls: 'review-must-fix', pr: 1, head: 'b' },
      { at: '2026-12-14T10:32:00Z', event: 'decision', action: 'wait', cls: 'review-required', pr: 9, head: 'q', why: 'security-4 secret:x · terra none' },
      { at: '2026-12-14T10:33:00Z', event: 'decision', action: 'land', pr: 2, head: 'w' },
    ];
    const s = r1Status(rows, p, now, land);
    expect(s.cleared_prs).toBe(2);
    expect(s.fail_rounds_max).toBe(3);
    expect(s.over_target).toEqual([2]);
    expect(s.edge_reject_ratio).toBeCloseTo(2 / 3);
    expect(s.edges_all_accepted_info).toBe(false);
    expect(s.pre_land_security_waits).toBe(1);
    expect(s.pre_land_security_wait_rows).toEqual([{ pr: 9, policy_key: 'land-review-hold.yaml#require_review.security4_path_contact' }]);
    expect(r1Status(rows, p, now, [...land, land[1]!]).pre_land_security_waits).toBe(1);
    expect(s.edge_blocked_lands).toBe(1);
  });
  test('no land ledger = unmeasured (null), never 0', () => {
    const s = r1Status(rows, p, now, null);
    expect(s.pre_land_security_waits).toBeNull();
    expect(s.edge_blocked_lands).toBeNull();
  });
});

describe('same claim as an r1 core', () => {
  test('a reworded re-raise matches · a new finding sharing two words does not', () => {
    expect(same(CORE2, '재시작 후 대기 파일을 덮어써 이전 결과가 유실된다')).toBe(true);
    expect(same(CORE2, '새 응답 경로에서 다른 결과가 유실된다')).toBe(false);
    expect(same(CORE2, `앞 지적(직전 head must #2): ${CORE2} — 근거: wait.ts:12`)).toBe(true);
  });
});

test('confirmation eligibility requires a warn, model fail, and a late finding', async () => {
  const { isLateFindingConfirmation } = await import('./r1-eval.js');
  const row = { verdict: 'warn', modelVerdict: 'fail', r1Gate: { late: [{ text: 'late' }] } };
  expect(isLateFindingConfirmation(row)).toBe(true);
  expect(isLateFindingConfirmation({ ...row, verdict: 'fail' })).toBe(false);
  expect(isLateFindingConfirmation({ ...row, verdict: 'pass' })).toBe(false);
  expect(isLateFindingConfirmation({ ...row, modelVerdict: 'pass' })).toBe(false);
  expect(isLateFindingConfirmation({ ...row, r1Gate: { late: [] } })).toBe(false);
});

describe('REVIEW-SPLIT-FIRST-WHEN-MANY — >4 r1 cores advise split first and group by meaning', () => {
  const many = [
    '잠금 없이 원장 파일을 동시에 갱신해 경합이 발생한다',
    '원장 파일 잠금 해제 전 다른 틱이 기록을 덮어쓴다',
    '재시작 후 상태 전이 커서가 초기화되어 중복 실행된다',
    '재시작 시 상태 전이 기록을 읽지 않고 건너뛴다',
    '외부 저장소 쓰기 권한 검사가 빠져 있다',
  ];
  test('<= 4 cores returns null from renderSplitFirstAdvice', () => {
    const e = evaluateRound1({ pr: 10, head: 'a'.repeat(40), at: '2026-12-22T10:00:00Z', mustFix: many.slice(0, 4), sceneOf }, t, p);
    expect(e.splitGroups).toBeUndefined();
    expect(renderSplitFirstAdvice(e, p, t.contract.tokenMin)).toBeNull();
  });
  test('>= 5 cores puts «나눠서 다시 내라» on the first line and groups findings by meaning', () => {
    const e = evaluateRound1({ pr: 11, head: 'b'.repeat(40), at: '2026-12-22T10:00:00Z', mustFix: many, sceneOf }, t, p);
    expect(e.core).toHaveLength(5);
    if (!e.splitGroups) throw new Error('five r1 cores must produce split groups');
    expect(e.splitGroups.length).toBeGreaterThanOrEqual(2);
    expect(e.splitGroups.length).toBeLessThan(5);
    const groups = groupCoreFindings(e.core, p, t.contract.tokenMin);
    expect(groups.length).toBe(e.splitGroups.length);
    const rendered = renderR1Eval(e, p);
    expect(rendered.split('\n')[0]).toStartWith('나눠서 다시 내라');
    expect(rendered).toContain('묶음 1');
    expect(rendered).toContain('묶음 2');
  });
});
