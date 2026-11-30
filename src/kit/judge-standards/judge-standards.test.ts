// JUD-LOOP-STANDARDS — the table (graphs/policies/judge-standards.yaml) ⊕ the one hold-ledger exception it needs.
// Expectations are independent literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addHold, liftHold, mayChange, readHolds } from '../../hold-ledger/hold-ledger.js';
import { decideStanding, loadJudgeStandards, parseJudgeStandards } from './index.js';

const p = loadJudgeStandards();
const T0 = new Date('2026-11-30T10:00:00.000Z');

describe('judge-standards policy', () => {
  test('the repo file reads: L0 OP · veto = security-4 · data-loss · money · main-path · CEO only via OP', () => {
    expect(p.l0).toBe('OP');
    expect(p.crownVia).toBe('OP');
    expect(p.vetoClasses).toEqual(['security-4', 'data-loss', 'money', 'main-path']);
    expect(p.crown).toEqual(['security-4-dispute', 'irreversible-external']);
    expect(p.vetoHold.ttlMs).toBe(24 * 3_600_000);
    expect(p.security4.clearVerdicts).toEqual(['pass', 'warn']);
  });
  test('a missing word is refused — no defaults in code', () => {
    expect(() => parseJudgeStandards({ version: 1 })).toThrow('criteria is required');
    expect(() => parseJudgeStandards({ version: 1, criteria: { tables: [], change: 'seat' } })).toThrow('criteria.change must be yaml-pr');
  });
});

describe('decideStanding — the JUD tab judgments', () => {
  test('security-4: a real finding → veto HOLD on the cell + ONE OP card · reviewed clear → sign · unreviewed → the author reviews', () => {
    const veto = decideStanding({ kind: 'security', cell: 'C-1', pr: 41001, owner: 'TC', findings: ['secret:token in log'], terraVerdict: 'fail' }, p);
    expect(veto).toMatchObject({ act: 'veto', hold: { owner: 'JUD', cells: ['C-1'], ttlMs: 86_400_000 }, card: { to: 'OP', key: 'std-veto:C-1:41001', crown: false } });
    expect(decideStanding({ kind: 'security', cell: 'C-1', pr: 41001, owner: 'TC', findings: [], terraVerdict: 'WARN' }, p).act).toBe('sign');
    expect(decideStanding({ kind: 'security', cell: 'C-1', pr: 41001, owner: 'TC', findings: [], terraVerdict: null }, p))
      .toMatchObject({ act: 'review', to: 'TC', command: 'elanous self review 41001' });
  });
  test('objections: a real defect in a veto class binds · an inference or a style point is a rejected finding', () => {
    expect(decideStanding({ kind: 'finding', cell: 'C-2', pr: 7, finding: { cls: 'money', text: 'double charge on retry', real: true } }, p).act).toBe('veto');
    expect(decideStanding({ kind: 'finding', cell: 'C-2', pr: 7, finding: { cls: 'money', text: 'might double charge', real: false } }, p))
      .toEqual({ act: 'reject', line: '리젝된 지적 1 — money (재현 안 된 추론): might double charge' });
    expect(decideStanding({ kind: 'finding', cell: 'C-2', pr: 7, finding: { cls: 'naming', text: 'rename x', real: true } }, p))
      .toEqual({ act: 'reject', line: '리젝된 지적 1 — naming (거부권 꼴 아님): rename x' });
  });
  test('must unmet → only the musts back to the owner (edges dropped, no FU cell)', () => {
    expect(decideStanding({ kind: 'must-unmet', cell: 'C-3', owner: 'HAND-04', musts: ['receipt on landed head'], edges: ['docs typo'] }, p))
      .toEqual({ act: 'return-must', to: 'HAND-04', musts: ['receipt on landed head'], line: '필수 1 반송 · 엣지 1 버림(FU 칸 0): receipt on landed head' });
  });
  test('criteria change = one YAML PR answer (same asker · same subject = one key)', () => {
    const a = decideStanding({ kind: 'criteria-change', from: 'tc-h-2', subject: 'focused' }, p);
    expect(a).toMatchObject({ act: 'yaml-pr', to: 'tc-h-2', key: 'std-criteria:TC-H-2:focused' });
    expect(a.act === 'yaml-pr' && a.line.includes('graphs/policies/judging.yaml')).toBe(true);
  });
  test('disputes: security-4 = the only CEO card (via OP) · anything else = OP card · out of the table = OP card with a recommendation', () => {
    expect(decideStanding({ kind: 'dispute', cell: 'C-4', cls: 'auth', from: 'HAND-1', text: 'not exploitable' }, p))
      .toMatchObject({ act: 'card', card: { to: 'OP', crown: true, key: 'std-crown:C-4:security-4-dispute' } });
    expect(decideStanding({ kind: 'dispute', cell: 'C-4', cls: 'irreversible-external', from: 'REL', text: 'publish now' }, p))
      .toMatchObject({ act: 'card', card: { crown: true } });
    expect(decideStanding({ kind: 'dispute', cell: 'C-4', cls: 'style', from: 'TERRA', text: 'x' }, p)).toMatchObject({ act: 'card', card: { to: 'OP', crown: false } });
    const u = decideStanding({ kind: 'unknown', subject: 'C-5', facts: 'sign did not verify' }, p);
    expect(u).toMatchObject({ act: 'card', card: { to: 'OP', crown: false, key: 'std-l0:C-5' } });
    expect(u.act === 'card' ? u.card.recommendation : '').not.toBe('');
  });
});

describe('hold-ledger — the butler adds and lifts only its own policy HOLD', () => {
  const quiet = { fact: null };
  test('policy row on named cells → added by JUDGE-BUTLER · lifted by it · not by a policy-less add · never a wildcard · never someone else\'s', () => {
    const r = mkdtempSync(join(tmpdir(), 'std-hold-'));
    expect(() => addHold(r, { owner: 'JUD', cells: ['C-1'], reason: 'r', unlock: 'u', by: 'JUDGE-BUTLER' }, { now: T0, ...quiet })).toThrow('only proposes and expires');
    expect(() => addHold(r, { owner: 'JUD', cells: ['*'], reason: 'r', unlock: 'u', by: 'JUDGE-BUTLER', policy: 'x#veto' }, { now: T0, ...quiet })).toThrow('only proposes and expires');
    const h = addHold(r, { owner: 'JUD', cells: ['C-1'], reason: '거부권', unlock: '실결함 0', by: 'JUDGE-BUTLER', policy: 'graphs/policies/judge-standards.yaml#veto' }, { now: T0, ...quiet });
    expect(h).toMatchObject({ id: 'H-1', owner: 'JUD', createdBy: 'JUDGE-BUTLER', policy: 'graphs/policies/judge-standards.yaml#veto', cells: ['C-1'] });
    addHold(r, { owner: 'TC', cells: ['C-9'], reason: 'r', unlock: 'u', by: 'TC' }, { now: T0, ...quiet });
    expect(mayChange(readHolds(r, T0)[1]!, 'JUDGE-BUTLER')).toBe(false);
    expect(() => liftHold(r, 'H-2', { by: 'JUDGE-BUTLER', reason: 'x' }, { now: T0, ...quiet, coordinatorsOf: () => [] })).toThrow('belongs to TC');
    expect(liftHold(r, 'H-1', { by: 'JUDGE-BUTLER', reason: '실결함 0' }, { now: T0, ...quiet, coordinatorsOf: () => [] })).toMatchObject({ state: 'lifted', closedBy: 'JUDGE-BUTLER' });
  });
});
