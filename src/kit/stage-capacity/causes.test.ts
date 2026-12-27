import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCause, gatherCauses, judgeCause, parkCause, mayHoldEnded, parkedNow, type CauseIo } from './causes.js';
import { causeLine } from './index.js';
import { loadStageCapacity, tailSince } from './live.js';

const KEY = 'cheap-check-0123456789abcdef', WHY = `hold: ${KEY} queued`;
const io = (o: Partial<CauseIo> = {}): CauseIo => ({ job: () => null, placement: () => null, review: () => null, ...o });

const park = (why: string, o: Partial<CauseIo> = {}, now: string | null = null) => parkCause(7, { why, head: 'a'.repeat(40) }, now, io(o));

test('the check itself names the reason, not the sentence that was written when it was asked', () => {
  const job = (status: string, rc: number | null = null) => park(WHY, { job: () => ({ status, rc }) });
  expect([job('done', 0), job('done', 1), job('done'), job('failed'), job('cancelled'), job('running'), job('queued')])
    .toEqual(['not-reboarded', 'check-red', 'check-lost', 'check-lost', 'check-lost', 'check-running', 'check-queued']);
  const queued = { job: () => ({ status: 'queued', rc: null }) };
  expect(checkCause(KEY, io({ ...queued, placement: () => ({ chosen: false, skipped: ['room-0'] }) }))).toBe('no-server');
  expect(checkCause(KEY, io({ ...queued, placement: () => ({ chosen: true, skipped: [] }) }))).toBe('check-queued');
});

test('no job file, a state nobody knows, or a review the ledger does not hold is «no record»', () => {
  expect([park(WHY), park(WHY, { job: () => ({ status: 'undefined', rc: null }) }), park('review fail by terra on this head')]).toEqual(['no-record', 'no-record', 'no-record']);
});

test('a review that passed later, or a newer head, is not the author\'s any more', () => {
  const why = 'review hold (queued): review fail by terra on this head';
  expect([park(why, { review: () => 'fail' }), park(why, { review: () => 'warn' }), park(why, { review: () => 'fail' }, 'b'.repeat(40)), park(why, { review: () => 'fail' }, 'a'.repeat(40))])
    .toEqual(['review-failed', 'review-passed', 'new-head', 'review-failed']);
  // a row without a head: the head the sentence names, else today's
  const bare = (why: string, now: string, review: CauseIo['review']) => parkCause(7, { why, head: null }, now, io({ review }));
  expect(bare(why, 'b'.repeat(40), (_, h) => h === 'b'.repeat(40) ? 'warn' : null)).toBe('review-passed');
  expect([bare('review fail by terra on ' + 'c'.repeat(12), 'c'.repeat(40), () => 'fail'), bare('review fail by terra on ' + 'c'.repeat(12), 'b'.repeat(40), () => 'fail')]).toEqual(['review-failed', 'new-head']);
  // the same diff failed on an older head, which the sentence names
  expect(park('review fail by hq:codex on 56a6b2001a39 (same PR-own diff)', { review: (_, h) => h === '56a6b2001a39' ? 'fail' : null })).toBe('review-failed');
});

test('park sentences without a check · an unknown one is counted as other', () => {
  expect(['review hold (queued): held: hold by OP: x', 'review pending before boarding: review fail by terra on 3b2d4aacc98f left core open', 'repair-lane: conflict · base a',
    'hold: freshness pre-tsc unmeasured · tsc: queued for guardian capacity', 'hold: pretsc-timeout · no answer in 9 s', 'something new'].map(w => park(w)))
    .toEqual(['held', 'review-pending', 'conflict', 'no-server', 'check-lost', 'other']);
});

test('a PR that left, landed by another door, ended, or is landed by the hand line does not wait', () => {
  const at = '2026-12-23T00:00:00Z', rows = [1, 2, 3, 4, 6].map(pr => ({ at, event: 'train.parked', pr, why: WHY })) as Record<string, unknown>[];
  rows.push({ event: 'train.unpark-drop', pr: 1 }, { at, event: 'train.parked', pr: 5, why: 'shadow: the hand line lands this PR' }, { event: 'train.take', prs: [4] });
  const list = (min: number) => ({ at: Date.parse(at) + min * 60_000, heads: new Map([[3, null]]) });
  expect([...parkedNow(rows, [2]).keys()]).toEqual([3, 6]);
  expect([...parkedNow(rows, [2], list(5)).keys()]).toEqual([3]);
  expect([...parkedNow(rows, [2], list(-5)).keys()]).toEqual([3, 6]); // the list is older than the park row
  // main unread: only a list newer than every waiting row can tell that none of them ended
  const ended = (landed: number[] | null, open: ReturnType<typeof list> | null) => mayHoldEnded(parkedNow(rows, landed ?? [], open), landed, open);
  expect([ended(null, list(5)), ended(null, list(-5)), ended(null, null), ended([2], list(-5))]).toEqual([false, true, true, false]);
});

test('judge refusals: the review ledger decides between failed, missing and unclear', () => {
  const why = 'Complete review_core — missing r1 core review clear on #7@0123456789ab';
  const v = (verdict: string | null) => judgeCause(why, io({ review: () => verdict }));
  expect([v('fail'), v(null), v('warn')]).toEqual(['review-failed', 'review-pending', 'review-unclear']);
  const two = `${why} #8@abcdefabcdef`;
  expect(judgeCause(two, io({ review: pr => pr === 7 ? null : 'FAIL' }))).toBe('review-failed');
  expect(judgeCause(two, io({ review: pr => pr === 7 ? null : 'unreadable' }))).toBe('review-unclear');
  expect(judgeCause(two, io({ review: pr => pr === 7 ? null : 'warn' }))).toBe('review-pending');
  expect(judgeCause(`${why} (#7 장면 부재 x → supply the scene)`, io())).toBe('no-proof');
  expect(judgeCause('시뮬 영수 미충족 — scene-red desktop/x regression 1', io())).toBe('proof-red');
  expect(judgeCause('new sentence', io())).toBe('other');
});

test('every reason the code can name has a label and an owner in the shipped policy', () => {
  const { causes } = loadStageCapacity();
  for (const id of ['no-server', 'check-queued', 'check-running', 'check-lost', 'not-reboarded', 'conflict', 'merge-lock', 'check-red', 'review-failed', 'review-pending', 'review-unclear', 'review-passed', 'new-head', 'held', 'no-proof', 'proof-red', 'hands-stalled', 'hands-idle', 'hands-no-pane', 'hands-pool-blocked', 'dsp-silent', 'launcher-jam'])
    expect([id, causes[id]?.owner]).toEqual([id, expect.stringMatching(/^[A-Z][A-Z-]+$/u)]);
  expect([causes.other?.owner, causes['no-record']?.owner]).toEqual([null, null]);
});

test('judge review precedence and main scene distinction are independent', () => {
  const why = 'Complete review_core #1@aaaaaaaaaaaa #2@bbbbbbbbbbbb';
  const reason = (a: string | null, b: string | null) => judgeCause(why, io({ review: pr => pr === 1 ? a : b }));
  expect(reason('fail', null)).toBe('review-failed');
  expect(reason('fail', 'unreadable')).toBe('review-failed');
  expect(reason('unreadable', null)).toBe('review-unclear');
  expect(reason('pass', null)).toBe('review-pending');
  const text = (id: string) => `Complete sim — 계약 장면 미등록 supervisors/${id} (착지 PR 이 장면을 쓰지 않음 → 장면 공급)`;
  const scenes = io({ sceneOnMain: s => s === 'supervisors/EXISTS' });
  expect(judgeCause(text('EXISTS'), scenes)).toBe('proof-not-accepted');
  expect(judgeCause(text('ABSENT'), scenes)).toBe('no-proof');
  expect(loadStageCapacity().causes['proof-not-accepted']).toEqual({ label: '장면이 main 에 있지만 인정되지 않음', owner: 'REVIEW-LOOP' });
});

test('two reasons of the same size are both named', () => {
  const c = (id: string, n: number, owner: string | null) => ({ id, label: id, n, owner });
  expect(causeLine({ of: 5, top: [c('a', 2, 'X'), c('b', 2, null), c('c', 1, 'Y')] })).toBe('2/5 a → X, 2/5 b → 주인 모름');
  expect(causeLine({ of: 1, top: [c('a', 1, 'X')], gap: '열차 원장 일부만 읽음' })).toBe('1/1 a → X [열차 원장 일부만 읽음]');
});

test('a ledger that got busier is read further back, and a rotated one is not taken for the whole', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tail-')), f = join(dir, 'e.jsonl');
  try {
    const row = (at: string, ev: string, pad = '') => JSON.stringify({ at, ev, pad }) + '\n';
    writeFileSync(f, row('2026-12-23T00:00:00Z', 'done') + row('2026-12-23T05:00:00Z', 'placement', 'x'.repeat(9_000)).repeat(1_000));
    const since = Date.parse('2026-12-23T01:00:00Z'), keep = (l: string) => !l.includes('"ev":"placement"');
    expect(tailSince(f, 100_000_000, since, keep)).toMatchObject({ rows: [{ ev: 'done' }], covers: true });
    expect(tailSince(f, 5_000_000, since, keep)).toEqual({ rows: [], covers: false, complete: false });
    writeFileSync(f, row('2026-12-23T05:00:00Z', 'done'));
    expect(tailSince(f, 1_000, since)!.covers).toBe(true);
    writeFileSync(`${f}.1`, '');
    expect(tailSince(f, 1_000, since)!.covers).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('hands shortfall causes are gathered from fresh ledgers and ignore stale or missing snapshots', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hands-causes-'));
  const now = Date.parse('2026-12-25T01:00:00Z');
  const freshAt = new Date(now - 60_000).toISOString();
  const staleAt = new Date(now - 120 * 60_000).toISOString();
  try {
    const p = loadStageCapacity();
    const empty = gatherCauses(dir, now, p, { pregate: [], pregateWhole: true, landed: [], tailSince });
    expect(empty.hands?.counts).toEqual([]);

    const dspDir = join(dir, 'loop-agents', 'dsp');
    const guardDir = join(dir, 'loop-agents', 'guardian');
    const snapDir = join(dir, 'fed-state', 'snapshots');
    for (const d of [dspDir, guardDir, snapDir]) mkdirSync(d, { recursive: true });

    // Stale snapshots are ignored.
    writeFileSync(join(dspDir, 'working-hands.json'), JSON.stringify({ at: staleAt, rosterReady: 2251, facet: { working: 22, idle: 0, stalled: 12 } }));
    expect(gatherCauses(dir, now, p, { pregate: [], pregateWhole: true, landed: [], tailSince }).hands?.counts).toEqual([]);

    // Fresh snapshots report stalled, idle, noPane, pool-blocked, and dsp-silent with exact counts.
    writeFileSync(join(dspDir, 'working-hands.json'), JSON.stringify({ at: freshAt, rosterReady: 2251, facet: { working: 22, idle: 3, stalled: 12 } }));
    writeFileSync(join(snapDir, 'latest.json'), JSON.stringify({ at: freshAt, totals: { hands: { working: 22, idle: 3, stalled: 12, noPane: 2 } } }));
    writeFileSync(join(guardDir, 'hand-pool.json'), JSON.stringify({ at: freshAt, plan: { blocked: 'max' } }));
    writeFileSync(join(dspDir, 'idle-hands.json'), JSON.stringify({ at: freshAt, 'dsp-silent': true, cause: 'cap' }));
    const res = gatherCauses(dir, now, p, { pregate: [], pregateWhole: true, landed: [], tailSince }).hands?.counts;
    expect(res).toEqual([
      { id: 'hands-stalled', n: 12 },
      { id: 'hands-idle', n: 3 },
      { id: 'hands-no-pane', n: 2 },
      { id: 'hands-pool-blocked', n: 1, detail: 'max' },
      { id: 'dsp-silent', n: 1, detail: 'cap' },
    ]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
