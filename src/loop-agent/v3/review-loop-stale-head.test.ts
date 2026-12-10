// REVIEW-CAP-ZERO-1209 E3 (12-09 21:00 P0): runs started on an older head of #44540 / #44545 ended «terra failed» because `self review`
// reviewed the current head — two of the three failures that lock terra out for 60 min (→ review stage cap 0).
import { describe, expect, test } from 'bun:test';
import { reviewFailureStreaks } from '../../kit/review-mix/index.js';
import { staleHeadFromLog } from './review-loop-kind.js';

const OLD = 'd379e2bd10364b1d38ef13e3162e24e0aaabde31';
const NEW = 'cef71cdc683e7feaf57b585e48f1e553e1834430';
// 출처: 12-09 21:00 run log of #44540 (old head d379e2bd) — the review JSON it printed names the new head
const LOG = `[review route] …\\n{"pr":"44540","model":"gpt-6.1-terra","verdict":"fail","headCommit":"${NEW}","currentHeadCommit":"${NEW}","stale":false}`;

describe('REVIEW-CAP-ZERO-1209 stale head', () => {
  test('a run whose log reviewed another head is refused stale-head · same head or no head = null', () => {
    expect(staleHeadFromLog(LOG, OLD)).toBe(`stale-head:${NEW.slice(0, 12)}`);
    expect(staleHeadFromLog(LOG, NEW)).toBeNull();
    expect(staleHeadFromLog(LOG, NEW.slice(0, 12))).toBeNull();
    expect(staleHeadFromLog('failed: provider error', OLD)).toBeNull();
  });
  test('sim: three stale-head failures in a row leave terra unlocked · three real failures still lock it', () => {
    const now = Date.parse('2026-12-09T12:05:00Z');
    const streak = { runs: 3, blockMin: 60 };
    const rows = (refused: boolean) => [0, 1, 2].map(i => ({ reviewer: 'terra', at: now - (3 - i) * 60_000, failed: !refused, overload: false,
      refused: refused ? staleHeadFromLog(LOG, OLD) !== null : false }));
    expect(reviewFailureStreaks(rows(true), streak, now)).toEqual({});
    expect(Object.keys(reviewFailureStreaks(rows(false), streak, now))).toEqual(['terra']);
  });
});

// 22:0x: #44540@cef71 reviewed 4× in 30 min — the wait stayed on the land graph's old head d379 and was dispatched every tick.
import { rekeyStaleWaits } from '../../kit/review-loop/index.js';
import { reviewedHeadFromLog } from './review-loop-kind.js';
describe('REVIEW-CAP-ZERO-1209 E3 wait keyed by the current head', () => {
  test('the stale run records the head it reviewed', () => {
    expect(reviewedHeadFromLog(LOG, OLD)).toBe(NEW);
  });
  test('sim: a wait on the old head becomes the current head (its done result settles it · no re-dispatch) · a new land decision drops the entry', () => {
    const headNow = { '44540': { old: OLD, now: NEW, at: '2026-12-09T12:00:37Z' } };
    const waits = [{ pr: 44540, head: OLD, since: 'x' }, { pr: 44545, head: 'dd28fa4fcc65', since: 'y' }];
    const r = rekeyStaleWaits(waits, headNow);
    expect(r.waits.map(w => w.head)).toEqual([NEW, 'dd28fa4fcc65']);
    expect(Object.keys(r.keep)).toEqual(['44540']);
    const later = rekeyStaleWaits([{ pr: 44540, head: 'fffffffffff1', since: 'z' }], r.keep);
    expect(later.waits[0]!.head).toBe('fffffffffff1');
    expect(later.keep).toEqual({});
    expect(rekeyStaleWaits(waits, undefined).waits).toEqual(waits);
  });
});
