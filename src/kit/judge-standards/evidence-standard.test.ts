// JUDGE-STANDARD-ONE-YAML ⊕ RECEIPT-VALIDITY — graphs/policies/judge-standards.yaml evidence_standard · receipt_validity.
// Expectations are independent literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { disputeOf, JUDGE_STANDARDS_POLICY_FILE, loadJudgeStandards, parseJudgeStandards, receiptValidity, refusalKeyOf, strictRefusal } from './index.js';

const p = loadJudgeStandards();
const H1 = 'a'.repeat(40); const H2 = 'b'.repeat(40);

describe('evidence_standard — the repo file', () => {
  test('sufficient · not_required · keys · marker read from the one YAML', () => {
    expect(p.evidence.sufficient).toEqual(['same-head-receipt-focused-exit0', 'synthetic-event-receipt']);
    expect(p.evidence.notRequired).toEqual(['raw-output-per-file', 'unreproduced-inference', 'edge-case']);
    expect(p.evidence.holdOnly).toEqual(['security-4']);
    expect(p.evidence.keyMarker).toBe('근거키:');
    expect(p.evidence.keys).toContain('focused-new-failure');
    expect(p.evidence.keys).not.toContain('raw-output-per-file');
    expect(p.receipt.lightChecks).toEqual(['changed-tsc', 'rules']);
  });
  test('a key both refusing and not_required is refused · a full re-gate is refused', () => {
    const doc = parse(readFileSync(JUDGE_STANDARDS_POLICY_FILE, 'utf8')) as Record<string, any>;
    const both = structuredClone(doc); both.evidence_standard.strict_refusal.keys.push('edge-case');
    expect(() => parseJudgeStandards(both)).toThrow('edge-case is both a refusal key and not_required');
    const full = structuredClone(doc); full.receipt_validity.own_files_changed.full_regate = true;
    expect(() => parseJudgeStandards(full)).toThrow('full_regate must be false');
    const none = structuredClone(doc); delete none.evidence_standard;
    expect(() => parseJudgeStandards(none)).toThrow('evidence_standard is required');
  });
});

describe('strictRefusal — a refusal stricter than the standard needs a policy key', () => {
  const NIGHT = '#40897 merged · 동일 PR HEAD LIGHT focused exit 0; 파일별 원출력 미확보 · NOT_SIGNED (JUD 12-01)';
  test('no key (the 12-01 night batch wording) → dispute', () => {
    expect(strictRefusal(NIGHT, p.evidence)).toEqual({ stands: false, key: null, why: 'no-key' });
  });
  test('a not_required key → dispute · an unknown key → dispute · a standard key → stands', () => {
    expect(strictRefusal(`${NIGHT}\n근거키: raw-output-per-file`, p.evidence)).toEqual({ stands: false, key: 'raw-output-per-file', why: 'not-required' });
    expect(strictRefusal(`${NIGHT}\n근거키: vibes`, p.evidence)).toEqual({ stands: false, key: 'vibes', why: 'unknown-key' });
    expect(strictRefusal(`${NIGHT}\nNOT_SIGNED 근거키: focused-new-failure (src/x.test.ts)`, p.evidence)).toEqual({ stands: true, key: 'focused-new-failure' });
  });
  test('the last key line wins', () => {
    expect(refusalKeyOf('근거키: focused-new-failure\n근거키: edge-case', p.evidence)).toBe('edge-case');
  });
  test('dispute = ONE OP card (not a CEO card) ⊕ ONE owner FU request naming the remaining items', () => {
    const d = disputeOf('JUDGE-SCENE-FROM-PR-DIFF', 'JUD', { stands: false, key: null, why: 'no-key' }, NIGHT, p);
    expect(d.card.to).toBe('OP');
    expect(d.card.crown).toBe(false);
    expect(d.card.title).toContain('[판정 집사 → OP · 이의] JUDGE-SCENE-FROM-PR-DIFF');
    expect(d.card.recommendation).toContain('판정 집사가 서명했다');
    expect(d.fu).toContain('[판정 집사 · FU 요청] JUDGE-SCENE-FROM-PR-DIFF');
    expect(d.fu).toContain('파일별 원출력 미확보');
  });
});

describe('receiptValidity — «head 가 달라도 델타를 확인해 유효»', () => {
  test('same head → valid', () => {
    expect(receiptValidity({ receiptHead: H1, head: H1, ownDiffEqual: null, mainMergesOnly: null, ownFilesChanged: null }, p)).toMatchObject({ valid: true, via: 'same-head' });
  });
  test('① own diff equal → valid with the light checks', () => {
    expect(receiptValidity({ receiptHead: H1, head: H2, ownDiffEqual: true, mainMergesOnly: false, ownFilesChanged: [] }, p)).toMatchObject({ valid: true, via: 'own-diff-equal', lightChecks: ['changed-tsc', 'rules'] });
  });
  test('② head differs · delta = main merges only → valid + changed-tsc·rules on the head', () => {
    const v = receiptValidity({ receiptHead: H1, head: H2, ownDiffEqual: false, mainMergesOnly: true, ownFilesChanged: [] }, p);
    expect(v).toMatchObject({ valid: true, via: 'main-merges-only', lightChecks: ['changed-tsc', 'rules'] });
  });
  test('② the delta changed own files → only their focused re-run (no full re-gate)', () => {
    const v = receiptValidity({ receiptHead: H1, head: H2, ownDiffEqual: false, mainMergesOnly: false, ownFilesChanged: ['src/a.ts'] }, p);
    expect(v).toMatchObject({ valid: false, via: 'own-delta', rerunFocusedFor: ['src/a.ts'], fullRegate: false });
    expect(v.line).toContain('델타 게이트');
  });
  test('③ merged cell: the merge commit PR diff == the receipt diff → valid', () => {
    expect(receiptValidity({ receiptHead: H1, head: H2, ownDiffEqual: null, mainMergesOnly: null, ownFilesChanged: null, mergeCommitDiffEqual: true }, p)).toMatchObject({ valid: true, via: 'merge-commit-diff' });
  });
  test('unreadable delta → delta-focused, never a full re-gate', () => {
    expect(receiptValidity({ receiptHead: H1, head: H2, ownDiffEqual: null, mainMergesOnly: null, ownFilesChanged: null }, p)).toMatchObject({ valid: false, via: 'unknown', fullRegate: false });
  });
});
