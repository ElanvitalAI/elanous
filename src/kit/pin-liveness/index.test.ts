import { describe, expect, test } from 'bun:test';
import { deadlineRule, decayWeight, judgePin, judgePinWith, loadLivenessPolicy, parseLivenessPolicy, planRef, planWorktree, refSpec, sweepPins, worktreeSpec, type PinSpec, type RefFacts, type WorktreeFacts } from './index.js';

// Expected values are literals (rule 11): the rule under test is written in the YAML below, not read from the shipped policy.
const POLICY = parseLivenessPolicy(`schema: pin-liveness-policy/1
kinds:
  k:        { grace_min: 10, half_life_min: 20, suspect_below: 0.25, unknown_weight: 0.5 }
  worktree: { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
  branch:   { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
  ref:      { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
`);
const MS_PER_MIN = 60_000;
const T = Date.parse('2026-11-29T12:00:00Z');
interface P { id: string; at: number | null; end?: string }
const spec: PinSpec<P> = { kind: () => 'k', id: (p) => p.id, evidence: (p) => [{ source: 'act', atMs: p.at }], ended: (p) => p.end ?? null };

describe('pin-liveness rule', () => {
  test('full weight inside the grace, then halving every half-life', () => {
    const r = POLICY.kinds.k!;
    expect(decayWeight(5, r)).toBe(1);
    expect(decayWeight(30, r)).toBe(0.5);
    expect(decayWeight(50, r)).toBe(0.25);
  });
  test('states: live → decaying → suspect · ended at once · unknown never suspect', () => {
    expect(judgePin({ id: 'a', at: T - 5 * MS_PER_MIN }, spec, POLICY, T).state).toBe('live');
    expect(judgePin({ id: 'a', at: T - 30 * MS_PER_MIN }, spec, POLICY, T)).toMatchObject({ state: 'decaying', weight: 0.5, basis: 'act' });
    expect(judgePin({ id: 'a', at: T - 70 * MS_PER_MIN }, spec, POLICY, T).state).toBe('suspect');
    expect(judgePin({ id: 'a', at: T, end: 'tab-closed' }, spec, POLICY, T)).toMatchObject({ state: 'ended', weight: 0, basis: 'tab-closed' });
    expect(judgePin({ id: 'a', at: null }, spec, POLICY, T)).toMatchObject({ state: 'unknown', weight: 0.5 });
  });
  test('sweep: each suspect through dispose once · a throwing dispose is reported, never fatal', () => {
    const seen: string[] = [];
    const r = sweepPins([{ id: 'live', at: T }, { id: 'old', at: T - 200 * MS_PER_MIN }, { id: 'bad', at: T - 300 * MS_PER_MIN }, { id: 'gone', at: T, end: 'released' }], spec, POLICY, T,
      (p) => { if (p.id === 'bad') throw new Error('door down'); seen.push(p.id); return 'returned'; });
    expect(r.kept.map(p => p.id)).toEqual(['live']);
    expect(r.suspects.map(s => s.item.id)).toEqual(['old', 'bad']);
    expect(r.ended.map(s => s.item.id)).toEqual(['gone']);
    expect(seen).toEqual(['old']);
    expect(r.disposed).toEqual([{ id: 'old', result: 'returned' }, { id: 'bad', result: { error: 'door down' } }]);
  });
  test('a policy without a field is refused (fail-closed) · the shipped policy parses', () => {
    expect(() => parseLivenessPolicy('schema: pin-liveness-policy/1\nkinds:\n  k: { grace_min: 1 }\n')).toThrow(/half_life_min/);
    expect(() => parseLivenessPolicy('schema: nope\nkinds: {}\n')).toThrow(/schema/);
    expect(Object.keys(loadLivenessPolicy().kinds)).toContain('worktree');
  });
});

describe('git debris kinds (plan only)', () => {
  const wt = (o: Partial<WorktreeFacts>): WorktreeFacts => ({ path: '/w/x', branch: 'b', owner: 'HAND-01', ownerTabAtMs: null, lastCommitMs: null, lastChangeMs: null, openPrUpdatedMs: null, dirty: false, unpushed: 0, released: false, ...o });
  test('an expired worktree → the return ritual plan, archive first when work is unpushed', () => {
    const r = sweepPins([wt({ lastCommitMs: T - 600 * MS_PER_MIN, unpushed: 2 }), wt({ path: '/w/y', ownerTabAtMs: T - MS_PER_MIN })], worktreeSpec, POLICY, T, planWorktree);
    expect(r.suspects.map(s => s.item.path)).toEqual(['/w/x']);
    expect(r.disposed[0]!.result).toMatchObject({ id: 'worktree:/w/x', action: 'return-ritual', archiveFirst: true });
    expect(r.kept.map(w => w.path)).toEqual(['/w/y']);
  });
  test('refs: PR closed with 0 own commits = ended (delete) · own commits idle → archive-ref', () => {
    const ref = (o: Partial<RefFacts>): RefFacts => ({ ref: 'r', kind: 'branch', openPrUpdatedMs: null, ownCommits: 0, lastCommitMs: null, landed: false, prClosed: false, ...o });
    const closed = judgePin(ref({ prClosed: true }), refSpec, POLICY, T);
    expect(closed).toMatchObject({ state: 'ended', basis: 'pr-closed-no-own-commits' });
    expect(planRef(ref({ prClosed: true }), closed).action).toBe('delete');
    const own = ref({ ref: 'train-manager/pr/102', kind: 'ref', ownCommits: 3, lastCommitMs: T - 500 * MS_PER_MIN });
    const v = judgePin(own, refSpec, POLICY, T);
    expect(v.state).toBe('suspect');
    expect(planRef(own, v)).toMatchObject({ id: 'ref:train-manager/pr/102', action: 'archive-ref' });
  });
});

describe('deadline rules (PIN-LIVENESS-ONE · the holders that own their minutes)', () => {
  const at = (min: number) => ({ id: 'd', at: T - min * MS_PER_MIN });
  test('inclusive expire_min: suspect AT the deadline · strict: only after it · Infinity never', () => {
    expect(judgePinWith(at(89), spec, deadlineRule(90), T).state).toBe('live');
    expect(judgePinWith(at(90), spec, deadlineRule(90), T).state).toBe('suspect');
    expect(judgePinWith(at(360), spec, deadlineRule(360, { strict: true }), T).state).toBe('live');
    expect(judgePinWith(at(361), spec, deadlineRule(360, { strict: true }), T).state).toBe('suspect');
    expect(judgePinWith(at(1e9), spec, deadlineRule(Infinity), T).state).toBe('live');
  });
  test('policy expire_min / expire_strict parse · a bad value is refused', () => {
    const p = parseLivenessPolicy('schema: pin-liveness-policy/1\nkinds:\n  k: { grace_min: 10, half_life_min: 20, suspect_below: 0.25, unknown_weight: 1, expire_min: 15, expire_strict: true }\n');
    expect(p.kinds.k).toMatchObject({ expireMin: 15, expireStrict: true });
    expect(judgePin({ id: 'a', at: T - 16 * MS_PER_MIN }, spec, p, T)).toMatchObject({ state: 'suspect', basis: 'act' });
    expect(() => parseLivenessPolicy('schema: pin-liveness-policy/1\nkinds:\n  k: { grace_min: 1, half_life_min: 1, suspect_below: 0.1, unknown_weight: 1, expire_min: -1 }\n')).toThrow(/expire_min/);
    expect(Object.keys(loadLivenessPolicy().kinds)).toEqual(expect.arrayContaining(['draft-pr', 'work-block', 'cell-lease', 'registry-row']));
  });
  test('an open PR or an unreadable count never lets a ref be deleted', () => {
    const ref = (o: Partial<RefFacts>): RefFacts => ({ ref: 'r', kind: 'branch', openPrUpdatedMs: null, ownCommits: 0, lastCommitMs: null, landed: false, prClosed: false, ...o });
    const v = judgePin(ref({ prClosed: true }), refSpec, POLICY, T);
    expect(planRef(ref({ prClosed: true, openPrUpdatedMs: T - 9e9 }), v).action).toBe('keep');
    expect(planRef(ref({ prClosed: true, ownCommits: Number.NaN }), v).action).toBe('keep');
    expect(planRef(ref({}), v).action).toBe('keep');
    expect(judgePin(ref({ landed: true, ownCommits: -1 }), refSpec, POLICY, T).state).not.toBe('ended');
  });
});
