import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runSelfReviewCliCommand } from '../../agent-substrate/self-review-cli.js';
import { harness, OPTS, HEAD_A } from '../../agent-substrate/self-review-cli-test-fixture.js';
import { writeReviewWaiver, loadReviewHoldPolicy } from '../../land-graph/review-hold.js';
import {
  COURSES, appendRoundsLedger, decideCourse, directionRow, loadReviewRoundsPolicy, planRound, readRoundsLedger, roundNumber, type CourseFacts, type RoundsLedgerRow,
} from './index.js';
import { observeReviewRounds, recordReviewDirection } from './live.js';

const p = loadReviewRoundsPolicy();
const base: CourseFacts = { core: ['두 틱이 동시에 같은 칸을 실행한다'], splitSuggested: false, merge: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', state: 'OPEN' },
  cells: [{ id: 'A', status: 'yellow', predecessors: [] }] };

describe('review-rounds policy', () => {
  test('six courses · order covers each once · hold label is a land-review-hold held label', () => {
    expect([...p.order].sort()).toEqual([...COURSES].sort());
    const hold = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-review-hold.yaml'), 'utf8')) as { held: { labels: string[] } };
    expect(hold.held.labels).toContain(p.prerequisite.holdLabel);
  });
});

describe('decideCourse', () => {
  test('core defect → fleet-repair', () => expect(decideCourse(base, p).course).toBe('fleet-repair'));
  test('conflict → smart-merge', () => expect(decideCourse({ ...base, merge: { mergeable: 'CONFLICTING' } }, p).course).toBe('smart-merge'));
  test('behind → smart-merge', () => expect(decideCourse({ ...base, merge: { mergeStateStatus: 'BEHIND' } }, p).course).toBe('smart-merge'));
  test('env-only cores → re-pregate', () => expect(decideCourse({ ...base, core: ['flaky runner timeout on the CI host'] }, p).course).toBe('re-pregate'));
  test('no core → core-edge-split', () => expect(decideCourse({ ...base, core: [] }, p).course).toBe('core-edge-split'));
  test('split suggested → core-edge-split', () => expect(decideCourse({ ...base, splitSuggested: true }, p).course).toBe('core-edge-split'));
  test('cell done → close', () => expect(decideCourse({ ...base, cells: [{ id: 'A', status: 'done', predecessors: [] }] }, p).course).toBe('close'));
  test('PR merged → close', () => expect(decideCourse({ ...base, merge: { state: 'MERGED' } }, p).course).toBe('close'));
  test('yellow predecessor → prerequisite (before smart-merge)', () => {
    const d = decideCourse({ ...base, merge: { mergeable: 'CONFLICTING' }, cells: [{ id: 'A', status: 'yellow', predecessors: [{ id: 'P', status: 'yellow' }, { id: 'Q', status: 'green' }] }] }, p);
    expect(d.course).toBe('prerequisite');
    expect(d.unmet).toEqual(['P']);
  });
  test('unread merge state or board → provisional (never fixed) · known facts → fixed', () => {
    expect(decideCourse({ ...base, merge: null }, p).provisional).toBe(true);
    expect(decideCourse({ ...base, cells: null }, p).provisional).toBe(true);
    expect(decideCourse(base, p).provisional).toBeUndefined();
  });
  test('unknown predecessor status is no prerequisite', () =>
    expect(decideCourse({ ...base, cells: [{ id: 'A', status: 'yellow', predecessors: [{ id: 'P', status: null }] }] }, p).course).toBe('fleet-repair'));
});

describe('planRound', () => {
  const plan = (o: Partial<Parameters<typeof planRound>[0]>) => planRound({ pr: 1, head: 'a'.repeat(40), mode: 'r1', round: 1, roundCap: 5,
    r1Core: { total: 1, open: 1 }, ledger: [], owner: 'TC', facts: () => base, ...o }, p);
  test('r1 decides the course once; a recorded course is reused', () => {
    expect(plan({})!.course).toMatchObject({ course: 'fleet-repair', fresh: true });
    const ledger: RoundsLedgerRow[] = [{ at: 'x', kind: 'review-triage-course', pr: 1, head: 'h', course: 'smart-merge', why: 'w', actor: 'A', door: 'd', dueMin: 1, verify: 'v' }];
    expect(plan({ ledger, mode: 'gate', round: 2 })!.course).toMatchObject({ course: 'smart-merge', fresh: false });
  });
  test('r3 without direction → directionRequired · with direction → not', () => {
    expect(plan({ mode: 'gate', round: 2 })!.directionRequired).toBe(false);
    expect(plan({ mode: 'gate', round: 3 })!.directionRequired).toBe(true);
    const d = directionRow({ pr: 1, choice: 'continue', reason: 'cores closing', by: 'OP', at: 'x' }, p) as RoundsLedgerRow;
    expect(plan({ mode: 'gate', round: 3, ledger: [d] })!.directionRequired).toBe(false);
  });
  test('r1 core closure', () => expect(plan({ mode: 'gate', round: 2, r1Core: { total: 2, open: 0 } })!.r1Core).toEqual({ total: 2, open: 0, closed: 2, allClosed: true }));
  test('direction choice validated', () => {
    expect(directionRow({ pr: 1, choice: 'nope', reason: 'r', by: 'OP', at: 'x' }, p)).toBeString();
    expect(directionRow({ pr: 1, choice: 'close', reason: ' ', by: 'OP', at: 'x' }, p)).toBeString();
  });
});

test('roundNumber counts distinct heads from the r1 head', () => {
  const rows = [{ head: 'p', at: '1' }, { head: 'a', at: '2' }, { head: 'b', at: '3' }, { head: 'b', at: '4' }];
  expect(roundNumber(rows, 'a', 'a')).toBe(1);
  expect(roundNumber(rows, 'b', 'a')).toBe(2);
  expect(roundNumber(rows, 'c', 'a')).toBe(3);
  expect(roundNumber(rows, 'z', 'z')).toBe(1);
});

test('a failed mail is retried on the next observation; a provisional course writes no row', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-rounds-'));
  try {
    const field = planRound({ pr: 8, head: 'c'.repeat(40), mode: 'r1', round: 3, roundCap: 5, r1Core: { total: 1, open: 1 }, ledger: [], owner: 'TC', facts: () => ({ ...base, merge: null }) }, p)!;
    expect(field.course?.provisional).toBe(true);
    let up = false; const mails: string[] = [];
    const o = { root, row: { reviewRounds: field }, pr: '8', head: 'c'.repeat(40), now: new Date(0), post: (to: string) => { if (!up) throw new Error('down'); mails.push(to); } };
    expect(observeReviewRounds(o, p).wrote).toEqual(['review-direction-required']);
    up = true;
    expect(observeReviewRounds(o, p).wrote).toEqual(['review-direction-required']);
    expect(observeReviewRounds(o, p).wrote).toEqual([]);
    expect(mails).toEqual(['REVIEW-LOOP']);
    expect(readRoundsLedger(root, p).some(r => r.kind === 'review-triage-course')).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('observe writes each row once and mails the owner once per head', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-rounds-'));
  try {
    const mails: string[] = [];
    const field = planRound({ pr: 7, head: 'b'.repeat(40), mode: 'gate', round: 3, roundCap: 5, r1Core: { total: 1, open: 1 }, ledger: [], owner: 'TC', facts: () => base }, p)!;
    const row = { reviewRounds: field };
    const o = { root, row, pr: '7', head: 'b'.repeat(40), now: new Date(0), post: (to: string) => { mails.push(to); } };
    // A gate round with no recorded course (the r1 row lost) decides and records it now.
    expect(observeReviewRounds(o, p).wrote).toEqual(['review-triage-course', 'review-direction-required']);
    expect(observeReviewRounds(o, p).wrote).toEqual([]);
    expect(mails).toEqual(['REVIEW-LOOP']);
    expect(recordReviewDirection(root, { pr: 7, choice: 'continue', reason: 'r', by: 'OP', now: new Date(0) }, p).ok).toBe(true);
    expect(readRoundsLedger(root, p).map(r => r.kind)).toEqual(['review-triage-course', 'review-direction-required', 'review-direction']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('review entry sends PR decisions, including earlier-head waiver, to the reviewer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-decisions-'));
  const old = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    appendRoundsLedger(root, p, { at: '2027-01-01T00:00:00Z', kind: 'review-direction', pr: 48459, choice: 'continue', reason: 'accepted without execution', by: 'OP' });
    appendRoundsLedger(root, p, { at: '2027-01-01T00:00:00Z', kind: 'review-direction', pr: 48460, choice: 'continue', reason: 'other PR secret', by: 'OP' });
    writeReviewWaiver(root, loadReviewHoldPolicy(), { pr: 48459, head: HEAD_A, by: 'OP', reason: 'runner evidence waived' });
    const h = harness();
    await runSelfReviewCliCommand(['48459'], { ...OPTS, json: true }, h.deps);
    const input = h.reviewInputs[0];
    expect(input?.reviewScopeContract).toContain('accepted without execution');
    expect(input?.reviewScopeContract).toContain('runner evidence waived');
    expect(input?.reviewScopeContract).toContain(HEAD_A);
    expect(input?.reviewScopeContract).not.toContain('other PR secret');
  } finally {
    if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
    rmSync(root, { recursive: true, force: true });
  }
});
