// LAND-DECIDE-HOLD-CHANGED-COST (12-09 21:3x KST · last-tick.json 12:30Z: decideMs 385,680 · evaluated 4 · reused 336 ·
// deferredDecides 224 · «hold-changed · parked» 8.1 s). Measured on the live HQ:
//   ① a re-measured PR runs vetoFor → the customer-name guard, which fetched `pull/<N>/head` before every scan — 4 min 03 s for a
//     head already present (connectivity walk) → the 60 s timeout → null → never cached → 293 of 724 open heads paid it again on
//     every re-measure (hold-changed · receipt-changed …). Fix: a present head is diffed directly (cat-file first).
//   ② every PR's fixed cost scanned the whole 47,874-row ledger ~15× (lastFor · stickyRefusal · in-flight · card dedupe; the resume
//     pass 3 × 3,195 landing rows = 1.5 s) ⊕ the incident file per PR ⊕ review-waivers.jsonl (169 KB) re-parsed per PR (8.8 ms).
// Scene: 300 open PRs · a 48,000-row ledger (old lands of other PRs ⊕ 40 decisions/refusals of history per open PR) · a warm
// tick where one PR's hold file changed. Done-when: the warm tick decides the 300 PRs inside the 60 s target (real clock) · only
// the PR whose hold moved is «hold-changed» (no global component flips every PR) · a waiver row is seen on the next read.
import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncrementalDecideDeps } from './incremental-decide.js';
import { tickLand, type LandDeps, type LedgerRow, type PrInfo } from './land-graph.js';
import { readReviewWaivers, type ReviewHoldPolicy } from './review-hold.js';
import { nameGuardAdded } from '../cli/land-graph-cli.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const root = (): string => { const d = mkdtempSync(join(tmpdir(), 'land-hold-cost-')); dirs.push(d); return d; };
const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;
const pr = (n: number): PrInfo => ({ number: n, head: sha('a', n), base: 'main', draft: false, state: 'OPEN', title: `feat: #${n}`, author: 'HAND-AGY-3', files: [`src/mod-${n}/index.ts`], headRef: `hand/pr-${n}` });

function seedLedger(stateRoot: string, open: readonly PrInfo[]): number {
  const at = '2026-12-08T00:00:00.000Z'; const lines: string[] = [];
  const add = (r: Omit<LedgerRow, 'at' | 'mode'>) => lines.push(JSON.stringify({ at, mode: 'live', ...r }));
  // old lands of other PRs (the resume pass walks every landing row)
  for (let i = 0; i < 12_000; i++) { const n = 10_000 + i; add({ pr: n, head: sha('b', n), event: 'landing' }); add({ pr: n, head: sha('b', n), event: 'landed' }); add({ pr: n, head: sha('b', n), event: 'noticed' }); }
  // history of the open PRs (old heads · refusals · decisions)
  for (const p of open) for (let k = 0; k < 40; k++) add(k % 4 === 0 ? { pr: p.number, head: sha('c', p.number * 100 + k), event: 'refused', cls: 'pregate-red', why: 'old head' } : { pr: p.number, head: sha('c', p.number * 100 + k), event: 'decision', action: 'wait', why: 'no receipt' });
  mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
  writeFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'), `${lines.join('\n')}\n`);
  return lines.length;
}

describe('LAND-DECIDE-HOLD-CHANGED-COST', () => {
  test('300 PRs over a 48k-row ledger: the warm tick fits the 60 s target · only the PR whose hold moved is hold-changed', async () => {
    const stateRoot = root();
    const prs = Array.from({ length: 300 }, (_, i) => pr(50_000 + i));
    expect(seedLedger(stateRoot, prs)).toBe(48_000);
    const holdMark = new Map<number, string>();
    const incremental: IncrementalDecideDeps = {
      mainSha: () => sha('m', 1), mainChangedFiles: () => new Set(),
      receiptFingerprint: (n, h) => `none:${n}:${h.slice(0, 12)}`,
      holdFingerprint: (n) => holdMark.get(n) ?? 'hold:0',
    };
    const measured: number[] = [];
    const deps = (): LandDeps => ({
      now: () => new Date('2026-12-09T12:00:00.000Z'), stateRoot, mode: 'shadow', slots: 2,
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: (n) => { measured.push(n); return null; },
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      incremental, decideBudgetSec: 180,
    });
    const cold = await tickLand(deps());
    expect(cold.incremental?.reasons).toEqual({ 'cache-miss': 300 });
    measured.length = 0;
    holdMark.set(50_007, 'hold:1');
    const t0 = Date.now();
    const warm = await tickLand(deps());
    const ms = Date.now() - t0;
    expect(warm.incremental?.reasons).toEqual({ 'hold-changed': 1 });
    expect(measured).toEqual([50_007]);
    expect(warm.budget?.deferredDecides ?? 0).toBe(0);
    expect(warm.decisions.filter(d => prs.some(p => p.number === d.pr)).length).toBe(300);
    expect(ms).toBeLessThan(60_000);
    // the per-PR fixed cost is the PR's own history, not the ledger: the warm pass stays a small fraction of the target
    expect(warm.phases?.decideMs ?? 0).toBeLessThan(20_000);
  }, 120_000);

  test('review waivers: one parse per file version · a new row is seen on the next read · rows per PR in file order', () => {
    const stateRoot = root();
    const policy = { waiverLedger: 'land-graph/review-waivers.jsonl' } as unknown as ReviewHoldPolicy;
    const p = join(stateRoot, policy.waiverLedger);
    mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
    const w = (n: number, k: number) => `${JSON.stringify({ pr: n, head: sha('h', k), by: 'OP', reason: `r${k}`, at: `2026-12-09T00:00:0${k}.000Z` })}\n`;
    writeFileSync(p, w(1, 1) + w(2, 2) + 'torn{\n' + w(1, 3));
    expect(readReviewWaivers(stateRoot, policy, 1).map(x => x.reason)).toEqual(['r1', 'r3']);
    expect(readReviewWaivers(stateRoot, policy, 3)).toEqual([]);
    appendFileSync(p, w(3, 4));
    expect(readReviewWaivers(stateRoot, policy, 3).map(x => x.reason)).toEqual(['r4']);
    // the caller may mutate its copy without touching the index
    readReviewWaivers(stateRoot, policy, 1).push({ pr: 1, head: 'x', by: 'X', reason: 'x', at: '' });
    expect(readReviewWaivers(stateRoot, policy, 1).length).toBe(2);
  });

  test('customer-name read: a head already present is diffed without a fetch · a missing head is fetched once · a failed fetch reads null', () => {
    const calls: string[] = [];
    const git = (present: boolean, fetchOk = true) => (args: string[]) => {
      calls.push(args[0]!);
      if (args[0] === 'cat-file') return { status: present ? 0 : 1, stdout: '' };
      if (args[0] === 'fetch') return { status: fetchOk ? 0 : 128, stdout: '' };
      return { status: 0, stdout: '+const a = 1;\n+const b = 2;' };
    };
    expect(nameGuardAdded(git(true), { number: 1, head: sha('a', 1) })?.added.length).toBe(2);
    expect(calls).toEqual(['cat-file', 'diff']);
    calls.length = 0;
    expect(nameGuardAdded(git(false), { number: 1, head: sha('a', 1) })?.added.length).toBe(2);
    expect(calls).toEqual(['cat-file', 'fetch', 'diff']);
    calls.length = 0;
    expect(nameGuardAdded(git(false, false), { number: 1, head: sha('a', 1) })).toBeNull();
    expect(calls).toEqual(['cat-file', 'fetch']);
  });

  test('budget-deferred cars are decided first on the next tick — newer PRs ahead in land order do not starve them', async () => {
    const stateRoot = root();
    let clockMs = 0; const measured: number[] = [];
    const first = Array.from({ length: 28 }, (_, i) => pr(60_000 + i));
    let prs: PrInfo[] = first;
    const incremental: IncrementalDecideDeps = { mainSha: () => sha('m', 1), mainChangedFiles: () => new Set(), receiptFingerprint: (n, h) => `none:${n}:${h.slice(0, 12)}` };
    const deps = (): LandDeps => ({
      now: () => new Date('2026-12-09T12:00:00.000Z'), stateRoot, mode: 'shadow', slots: 2,
      listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
      receipt: (n) => { measured.push(n); clockMs += 10_000; return null; },   // one re-measure = 10 s of tick clock
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      incremental, clock: () => clockMs, decideBudgetSec: 180,
    });
    const t1 = await tickLand(deps());
    const parked = t1.decisions.filter(d => /decide budget/.test(d.why ?? '')).map(d => d.pr);
    expect(parked.length).toBe(10);
    // 20 newer PRs arrive AHEAD of them in the land order (the front that ate the budget on the live HQ)
    prs = [...Array.from({ length: 20 }, (_, i) => pr(61_000 + i)), ...first];
    measured.length = 0; clockMs = 0;
    const t2 = await tickLand(deps());
    expect(measured.slice(0, 10).sort((a, b) => a - b)).toEqual([...parked].sort((a, b) => a - b));
    expect(t2.decisions.filter(d => parked.includes(d.pr) && /decide budget/.test(d.why ?? ''))).toEqual([]);
  });
});
