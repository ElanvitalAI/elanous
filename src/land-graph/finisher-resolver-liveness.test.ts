import { describe, expect, test } from 'bun:test';
import { FINISH_JOB_MAX_MS, REFRESH_RETRY_MS, jobKey, runFinisher, settle, type FinishBook, type FinishDeps } from './finisher.js';
import type { PrInfo } from './land-graph.js';

const started = Date.parse('2026-11-30T00:00:00Z');
const pr = { number: 42, head: 'abc' } as PrInfo;
const makeBook = (): FinishBook => ({ jobs: { [jobKey(42, 'abc', 'refresh')]: {
  pr: 42, head: 'abc', kind: 'refresh', state: 'resolving', at: new Date(started).toISOString(), pid: 123, smart: true,
} } });
const deps = (time: number, alive: boolean, refresh: FinishDeps['refresh']): FinishDeps => ({
  now: () => new Date(time), alive: () => alive, hasReceipt: () => null,
  launchPregate: () => ({ ok: false }), refresh,
});

describe('resolver liveness', () => {
  test('a live resolver beyond the timeout stays running and is not relaunched', () => {
    const book = makeBook();
    let calls = 0;
    const d = deps(started + FINISH_JOB_MAX_MS + REFRESH_RETRY_MS, true, () => { calls++; return { result: 'conflict' }; });
    expect(settle(book, d)).toHaveLength(0);
    expect(runFinisher(book, [{ pr, kind: 'refresh' }], d, true)[0].state).toBe('resolving');
    expect(calls).toBe(0);
  });
  test('a dead unresolved resolver retries only after the cooldown from settlement', () => {
    const book = makeBook();
    const ended = started + FINISH_JOB_MAX_MS + REFRESH_RETRY_MS;
    let calls = 0;
    const refresh: FinishDeps['refresh'] = () => { calls++; return { result: 'conflict' }; };
    const d = deps(ended, false, refresh);
    expect(settle(book, d)[0].state).toBe('failed');
    expect(runFinisher(book, [{ pr, kind: 'refresh' }], d, true)[0].state).toBe('failed');
    expect(calls).toBe(0);
    runFinisher(book, [{ pr, kind: 'refresh' }], deps(ended + REFRESH_RETRY_MS + 1, false, refresh), true);
    expect(calls).toBe(1);
  });
});
