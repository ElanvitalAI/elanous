// RESOURCE-LEDGER-TAIL-CACHE (12-07 01:1x P0) — literal scene: HQ's resource ledger events.jsonl reached 147 MB; three readers of one
// REVIEW-LOOP tick (world actors · LLM policy events · lane hosts) each re-read and re-parsed it whole — the largest CPU share of a
// tick that took 5 min wall for 23 s CPU at load 95. Now one process parses only the appended bytes. Rewritten · truncated · replaced
// files re-read whole; a half-written last line waits for the next read. No shadow mode.
import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readResourceLedger, readResourceLedgerShared, resetResourceLedgerCache } from './resource-ledger.js';

const POLICY = { minWorkers: 1, maxWorkers: 4, scaleDownCpuPercent: 70, scaleUpCpuPercent: 30, gateReserveWorkers: 1 }; // 출처: #43194 any valid train-worker-policy row (resource-ledger.ts validation)
const ev = (i: number) => JSON.stringify({ event: 'train-worker-policy', at: new Date(Date.UTC(2026, 11, 6, 15, i)).toISOString(), policy: { ...POLICY, maxWorkers: i + 1 } });
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); resetResourceLedgerCache(); });
const file = () => { const d = mkdtempSync(join(tmpdir(), 'rl-tail-')); dirs.push(d); return join(d, 'events.jsonl'); };
const maxes = (p: string) => readResourceLedgerShared(p).map((e) => (e as { policy: { maxWorkers: number } }).policy.maxWorkers);

describe('resource ledger: parse only what was appended', () => {
  test('append → the new rows join the cached ones, in order', () => {
    const p = file(); writeFileSync(p, `${ev(0)}\n${ev(1)}\n`);
    expect(maxes(p)).toEqual([1, 2]);
    appendFileSync(p, `${ev(2)}\n`);
    expect(maxes(p)).toEqual([1, 2, 3]);
    expect(maxes(p)).toEqual([1, 2, 3]);                       // unchanged → same rows
  });
  test('the shared view is frozen (a mutating caller throws, the cache stays) · the plain reader keeps fresh objects per call', () => {
    const p = file(); writeFileSync(p, `${ev(0)}\n`);
    const shared = readResourceLedgerShared(p);
    expect(() => { (shared as unknown as unknown[]).push(1); }).toThrow();
    expect(() => { (shared[0] as unknown as { policy: { maxWorkers: number } }).policy.maxWorkers = 99; }).toThrow();
    expect(maxes(p)).toEqual([1]);
    const a = readResourceLedger(p); (a[0] as unknown as { policy: { maxWorkers: number } }).policy.maxWorkers = 99;
    expect((readResourceLedger(p)[0] as unknown as { policy: { maxWorkers: number } }).policy.maxWorkers).toBe(1);
  });
  test('a half-written last line waits; once complete it is read', () => {
    const p = file(); writeFileSync(p, `${ev(0)}\n`);
    expect(maxes(p)).toEqual([1]);
    const line = ev(1); appendFileSync(p, line.slice(0, 20));
    expect(maxes(p)).toEqual([1]);
    appendFileSync(p, `${line.slice(20)}\n`);
    expect(maxes(p)).toEqual([1, 2]);
  });
  test('rewritten (same size, other bytes) · truncated · replaced (new inode) → whole re-read', () => {
    const p = file(); writeFileSync(p, `${ev(0)}\n${ev(1)}\n`);
    expect(maxes(p)).toEqual([1, 2]);
    writeFileSync(p, `${ev(5)}\n${ev(6)}\n`);                  // same length, different content
    expect(maxes(p)).toEqual([6, 7]);
    writeFileSync(p, `${ev(3)}\n`);                            // truncated
    expect(maxes(p)).toEqual([4]);
    const q = `${p}.new`; writeFileSync(q, `${ev(8)}\n`); renameSync(q, p);   // replaced
    expect(maxes(p)).toEqual([9]);
  });
  test('a complete last line without a newline (hand-written file) still counts', () => {
    const p = file(); writeFileSync(p, `${ev(0)}\n${ev(1)}`);
    expect(maxes(p)).toEqual([1, 2]);
  });
  test('missing file → [] (and the cache forgets it)', () => {
    expect(readResourceLedgerShared(join(tmpdir(), 'nope-rl', 'events.jsonl'))).toEqual([]);
  });
});
