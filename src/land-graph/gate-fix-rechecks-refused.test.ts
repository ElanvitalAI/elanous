import { describe, expect, test } from 'bun:test';
import { stickyRefusal, type LedgerRow } from './land-graph.js';
import { gateFixAfter, ratchetTags } from './red-receipt.js';

// GATE-FIX-RECHECKS-REFUSED (12-03): #42161 fixed the PUBLIC-EXPORT gate test timeout at 08:39 KST, but 47 heads kept the
// sticky `ratchet-preflight` refusal they got from the timed-out test and were never re-checked. A `fix` commit on main that
// names the refusal's gate tag re-judges that head once.
const HEAD = 'cd'.repeat(20);
// 출처: ledger row of #42150 (12-02 20:54Z) — the stored why, cut where the store cuts it.
const PE_WHY = 'STOP preflight rc=1 · ratchet: 게이트 자기검증 — 검사기가 실제로 «문다» > PUBLIC-EXPORT — 이 변경이 건드린 파일에는 공개본 유출 표지(사적 호스트 이름·왕관 표식)가 없다 · first failure: RATCHET_TEST (fail) 게이트 자기검증 — 검사기가 실제로 «문다» > PUBLIC-EXPORT — 이 변경이';
// 출처: ledger row of #38806 (12-02 12:28Z) — a real policy-constant growth next to the PUBLIC-EXPORT timeout.
const MIXED_WHY = 'STOP preflight rc=1 · ratchet: POLICY-CONSTANTS-RATCHET — no new policy-shaped TS constant in src/ > the repo adds no new | 게이트 자기검증 — 검사기가 실제로 «문다» > PUBLIC-EXPORT — 이 변경이 건드린 파일에는 공개본 유출 표지(사적 호스트 이름·왕관 표식)가 없다 | src/graph-kinds/code-node.ts: threshold 2 > 0 · first failure: RATCHET_TEST (fail) POLICY-CONSTANTS-RATCHET';
const FIX_42161 = { at: '2026-12-02T23:39:12Z', subject: 'fix(public-export): scoped leak-check reads only the changed files (PUBLIC-EXPORT-GATE-TIMEOUT) (#42161)' };
const refused = (at: string, why: string, cls: LedgerRow['cls'] = 'ratchet-preflight'): LedgerRow =>
  ({ at, mode: 'live', pr: 42150, head: HEAD, event: 'refused', cls, why, ctx: 'k' } as LedgerRow);

describe('gate fix on main re-checks refusals that name its gate', () => {
  test('tags: test-title ids of the ratchet cause · growth rows and prose carry none', () => {
    expect(ratchetTags(PE_WHY)).toEqual(['PUBLIC-EXPORT']);
    expect(ratchetTags(`gate refused this head: ${PE_WHY}`)).toEqual(['PUBLIC-EXPORT']);
    expect(ratchetTags(MIXED_WHY)).toEqual(['POLICY-CONSTANTS-RATCHET', 'PUBLIC-EXPORT']);
    expect(ratchetTags('STOP preflight rc=1')).toEqual([]);
    expect(ratchetTags('STOP preflight rc=1 · ratchet: src/loops/a.ts: host 1 > 0')).toEqual([]);
  });

  test('a later fix naming the tag frees the refusal · earlier fix, feat commit or another tag does not', () => {
    const r = refused('2026-12-02T20:54:23Z', PE_WHY);
    expect(gateFixAfter(r, [FIX_42161])).toBe(FIX_42161.subject);
    expect(gateFixAfter(r, [{ ...FIX_42161, at: '2026-12-02T20:00:00Z' }])).toBeNull();
    expect(gateFixAfter(r, [{ at: '2026-12-03T00:00:00Z', subject: 'feat(public-export): PUBLIC-EXPORT report page' }])).toBeNull();
    expect(gateFixAfter(r, [{ at: '2026-12-03T00:00:00Z', subject: 'fix(x): XPUBLIC-EXPORT and PUBLIC-EXPORTS are other gates' }])).toBeNull();
    expect(gateFixAfter(r, [{ at: '2026-12-03T00:00:00Z', subject: 'fix(rules): RESOURCE-FACTS-RATCHET flake' }])).toBeNull();
    expect(gateFixAfter(refused('2026-12-02T20:54:23Z', PE_WHY, 'tsc'), [FIX_42161])).toBeNull();
  });

  test('stickyRefusal: the fixed refusal stops binding once · a refusal after the fix binds again · no fixes = unchanged', () => {
    const before = refused('2026-12-02T20:54:23Z', PE_WHY);
    expect(stickyRefusal([before], 42150, HEAD, 'k').binding?.cls).toBe('ratchet-preflight');
    const freed = stickyRefusal([before], 42150, HEAD, 'k', [FIX_42161]);
    expect(freed.binding).toBeUndefined();
    expect(freed.rejudged?.at).toBe('2026-12-02T20:54:23Z');
    expect(freed.gateFix).toBe(FIX_42161.subject);
    const again = refused('2026-12-03T02:10:00Z', PE_WHY);
    expect(stickyRefusal([before, again], 42150, HEAD, 'k', [FIX_42161]).binding?.at).toBe('2026-12-03T02:10:00Z');
  });
});
