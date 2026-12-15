import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyR1Door, ledgerRowsOf, loadR1DoorPolicies, r1CapState } from './review-r1-door.js';

const CORE1 = '두 틱이 동시에 실행되어 같은 칸을 중복 실행한다';
const CORE2 = '재시작 뒤 대기 파일이 덮어써져 이전 결과가 유실된다';
const REJECT = 'README 문구가 바뀐 동작을 설명하지 않는다';
const SCENE = '장면을 추가해 재시작 경로를 확인해야 한다';
const H = (c: string) => c.repeat(40);
const pol = loadR1DoorPolicies()!;

function rootWith(rows: Array<{ head: string; at: string; row: Record<string, unknown> }>): string {
  const root = mkdtempSync(join(tmpdir(), 'r1-door-'));
  mkdirSync(join(root, 'review-results'), { recursive: true });
  for (const r of rows) writeFileSync(join(root, 'review-results', `pr-9-${r.head.slice(0, 12)}.json`),
    JSON.stringify({ pr: 9, reviewed: true, headCommit: r.head, at: r.at, ...r.row }));
  return root;
}

describe('applyR1Door — the hand door', () => {
  test('first FAIL → r1 (cores only on the must list · the rejected edge leaves it · one comment)', () => {
    const root = rootWith([]);
    const d = applyR1Door({ pr: '9', head: H('a'), at: '2026-12-14T10:00:00Z', root, owner: 'author', size: null,
      review: { verdict: 'fail', mustFix: [CORE1, REJECT, SCENE], shouldFix: [] } }, pol)!;
    expect(d.mode).toBe('r1');
    expect(d.review.mustFix).toEqual([CORE1]);
    expect(d.review.shouldFix).toEqual([SCENE]);
    expect(d.rejectComment).toContain(REJECT);
    expect(ledgerRowsOf({ ...d.fields, reviewed: true, verdict: 'fail' }, 9, H('a'), '2026-12-14T10:00:00Z').map(r => r.kind)).toEqual(['r1-eval', 'round']);
    rmSync(root, { recursive: true, force: true });
  });

  test('the r1 head reviewed again → the saved evaluation (r1-repeat · no second evaluation · no comment)', () => {
    const r1 = applyR1Door({ pr: '9', head: H('a'), at: '2026-12-14T10:00:00Z', root: rootWith([]), owner: 'author', size: null,
      review: { verdict: 'fail', mustFix: [CORE1, REJECT], shouldFix: [] } }, pol)!;
    const root = rootWith([{ head: H('a'), at: '2026-12-14T10:00:00Z', row: { verdict: 'fail', mustFix: [CORE1], ...r1.fields } }]);
    const again = applyR1Door({ pr: '9', head: H('a'), at: '2026-12-14T10:05:00Z', root, owner: 'author', size: null,
      review: { verdict: 'fail', mustFix: [CORE1, REJECT, 'another new edge wording'], shouldFix: [] } }, pol)!;
    expect(again.mode).toBe('r1-repeat');
    expect(again.r1).toEqual(r1.r1);
    expect(again.review.mustFix).toEqual([CORE1]);
    expect(again.rejectComment).toBeNull();
    expect(ledgerRowsOf({ ...again.fields, reviewed: true, verdict: 'fail' }, 9, H('a'), 'x').map(r => r.kind)).toEqual(['round']);
    rmSync(root, { recursive: true, force: true });
  });

  test('a later round: only an r1 core blocks · the reviewer verdict is kept as modelVerdict', () => {
    const r1 = applyR1Door({ pr: '9', head: H('a'), at: '2026-12-14T10:00:00Z', root: rootWith([]), owner: 'author', size: null,
      review: { verdict: 'fail', mustFix: [CORE1, CORE2], shouldFix: [] } }, pol)!;
    const root = rootWith([{ head: H('a'), at: '2026-12-14T10:00:00Z', row: { verdict: 'fail', mustFix: [CORE1, CORE2], ...r1.fields } }]);
    const g = applyR1Door({ pr: '9', head: H('b'), at: '2026-12-14T10:10:00Z', root, owner: 'author', size: null, modelVerdict: 'fail',
      review: { verdict: 'fail', mustFix: ['[NEW-CORRECTNESS] 새 응답 경로에서 다른 결과가 유실된다'], shouldFix: [] } }, pol)!;
    expect(g.mode).toBe('gate');
    expect(g.review.verdict).toBe('pass');
    expect(g.review.mustFix).toEqual([]);
    expect(g.fields.modelVerdict).toBe('fail');
    expect(g.gate?.closed).toEqual([CORE1, CORE2]);
    rmSync(root, { recursive: true, force: true });
  });

  test('a demoted model core remains open, but an unrelated should does not block', () => {
    const root = rootWith([]);
    const first = applyR1Door({ pr: '9', head: H('a'), at: '2026-12-14T10:00:00Z', root, owner: 'author', size: null,
      review: { verdict: 'fail', mustFix: [CORE1], shouldFix: [] } }, pol)!;
    writeFileSync(join(root, 'review-results', `pr-9-${H('a').slice(0, 12)}.json`), JSON.stringify({ pr: 9, reviewed: true,
      headCommit: H('a'), at: '2026-12-14T10:00:00Z', verdict: 'fail', ...first.fields }));
    const gated = applyR1Door({ pr: '9', head: H('b'), at: '2026-12-14T10:10:00Z', root, owner: 'author', size: null,
      modelVerdict: 'warn', modelCoreFindings: [CORE1, CORE2], review: { verdict: 'pass', mustFix: [], shouldFix: [CORE1, SCENE] } }, pol)!;
    expect(gated.gate?.open).toEqual([CORE1]);
    expect(gated.review.mustFix).toEqual([CORE1]);
    expect(gated.review.shouldFix).toEqual([SCENE]);
    writeFileSync(join(root, 'review-results', `pr-9-${H('b').slice(0, 12)}.json`), JSON.stringify({ pr: 9, reviewed: true,
      headCommit: H('b'), at: '2026-12-14T10:10:00Z', verdict: 'fail', ...gated.fields }));
    expect(r1CapState('9', root, 'author', pol)?.open).toBe(1);
    const pass = applyR1Door({ pr: '9', head: H('c'), at: '2026-12-14T10:20:00Z', root, owner: 'author', size: null,
      modelVerdict: 'pass', modelCoreFindings: [CORE1], review: { verdict: 'pass', mustFix: [], shouldFix: [] } }, pol)!;
    expect(pass.gate?.open).toEqual([]);
    rmSync(root, { recursive: true, force: true });
  });

  test('a FAIL saved before the door is no r1 (the old cap release) — the cap reads no r1 state', () => {
    const root = rootWith([{ head: H('a'), at: '2026-12-14T09:00:00Z', row: { verdict: 'fail', mustFix: [CORE1] } }]);
    expect(r1CapState('9', root, 'author', pol)).toBeNull();
    // Its first FAIL through the door is its r1.
    const d = applyR1Door({ pr: '9', head: H('b'), at: '2026-12-14T10:00:00Z', root, owner: 'author', size: null,
      review: { verdict: 'fail', mustFix: [CORE2], shouldFix: [] } }, pol)!;
    expect(d.mode).toBe('r1');
    rmSync(root, { recursive: true, force: true });
  });
});
