// ORPHAN-FAIL-PR-ADOPTION — the pure decision ⊕ the per-tick cap ⊕ the policy parse.
import { describe, expect, test } from 'bun:test';
import { loadOwnerBodyPolicy, type OwnerBodyFacts } from '../owner-body/index.js';
import { authorOf, decideOrphan as decide0, isAdopted, loadOrphanPolicy, parseOrphanPolicy, planOrphans, type AuthorActs, type OrphanPrFacts } from './index.js';

const NOW = new Date('2026-12-18T14:00:00Z');
const ago = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
const P = loadOrphanPolicy();
const BP = loadOwnerBodyPolicy();
const none: AuthorActs = a => ({ acting: false, why: `${a} gone` });
const decideOrphan = (f: OrphanPrFacts, p: typeof P, b: OwnerBodyFacts, bp: typeof BP, now: Date, acts: AuthorActs = none) => decide0(f, p, b, bp, now, acts);
const body = (dsp: 'act' | 'observe-only'): OwnerBodyFacts => ({ act: a => (a === 'DSP' ? dsp : 'not-a-loop'), ticking: () => true, deputy: () => null, up: () => null });
const pr = (o: Partial<OrphanPrFacts> = {}): OrphanPrFacts => ({ pr: 7, head: 'a'.repeat(40), branch: 'op/x', title: '[OP] x', createdAt: ago(600), draft: false,
  fail: { at: ago(P.answerGraceMin + 10), verdict: 'fail' }, writer: null, goal: { status: 'done' }, adoptedHead: false, adoptions: 0, ...o });

describe('orphan-pr decide', () => {
  test('an ended author → adopt, received by an acting DSP', () => {
    const x = decideOrphan(pr(), P, body('act'), BP, NOW);
    expect([x.kind, x.cell, x.resolved?.resolved_body]).toEqual(['adopt', 'LAND-REPAIR-7', 'DSP']);
  });
  test('the author keeps it: no FAIL · draft · inside the grace · a fresh writer · a live conductor goal · already adopted', () => {
    expect(decideOrphan(pr({ fail: null }), P, body('act'), BP, NOW).kind).toBe('not-failed');
    expect(decideOrphan(pr({ draft: true }), P, body('act'), BP, NOW).kind).toBe('author-may-answer');
    expect(decideOrphan(pr({ fail: { at: ago(1), verdict: 'fail' } }), P, body('act'), BP, NOW).kind).toBe('author-may-answer');
    expect(decideOrphan(pr({ writer: { seat: 'HAND-1', at: ago(1) } }), P, body('act'), BP, NOW).kind).toBe('author-alive');
    expect(decideOrphan(pr({ writer: { seat: 'HAND-1', at: ago(P.writerFreshMin + 1) } }), P, body('act'), BP, NOW).kind).toBe('adopt');
    expect(decideOrphan(pr({ goal: { status: 'placed' } }), P, body('act'), BP, NOW).kind).toBe('author-alive');
    expect(decideOrphan(pr({ adoptedHead: true }), P, body('act'), BP, NOW).kind).toBe('adopted');
  });
  test('old or adopted too often → close-candidate · nobody acts → the stand-in', () => {
    expect(decideOrphan(pr({ createdAt: ago((P.closeAfterDays + 1) * 1440) }), P, body('act'), BP, NOW).kind).toBe('close-candidate');
    expect(decideOrphan(pr({ adoptions: P.maxAdoptions }), P, body('act'), BP, NOW).kind).toBe('close-candidate');
    const x = decideOrphan(pr(), P, body('observe-only'), BP, NOW);
    expect([x.kind, x.resolved?.proxy]).toEqual(['no-receiver', true]);
  });
  test('per_tick_max caps the adoptions of one tick', () => {
    const many = Array.from({ length: P.perTickMax + 2 }, (_, i) => pr({ pr: i + 1 }));
    expect(planOrphans(many, P, body('act'), BP, NOW, none).filter(x => x.kind === 'adopt').length).toBe(P.perTickMax);
  });
  test('isAdopted matches a 12-char head', () => {
    expect(isAdopted({ 7: ['aaaaaaaaaaaa'] }, 7, 'a'.repeat(40))).toBe(true);
  });
  test('r1: the shipped authors map — an acting author keeps its FAIL PR · a gone one is adopted · a board unread holds', () => {
    expect([authorOf('hand04/x', P), authorOf('hand-100/y', P), authorOf('op/a', P), authorOf('capsule/z', P)]).toEqual(['HAND-04', 'HAND-100', null, null]);
    const acts: AuthorActs = a => ({ acting: a === 'HAND-04', why: a });
    expect(decideOrphan(pr({ branch: 'hand04/x' }), P, body('act'), BP, NOW, acts).kind).toBe('author-alive');
    expect(decideOrphan(pr({ branch: 'hand05/x' }), P, body('act'), BP, NOW, acts).kind).toBe('adopt');
    expect(decideOrphan(pr({ writer: 'unknown' }), P, body('act'), BP, NOW).kind).toBe('unmeasured');
  });
  test('policy: a broken file is loud', () => {
    expect(() => parseOrphanPolicy({ cell_prefix: 'LAND-REPAIR-', answer_grace_min: -1 })).toThrow(/answer_grace_min/);
  });
});
