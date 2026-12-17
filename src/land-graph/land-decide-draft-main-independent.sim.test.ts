// LAND-DECIDE-DRAFT-MAIN-INDEPENDENT (12-17 15:39 KST · 1h: 61 «decide budget 180 s spent · re-decide next tick» · main lands 25 → 14/h):
// the 06:35Z tick re-measured 81 PRs, 51 of them GitHub drafts whose only dirty reason was «main-touched-files» — the cached verdict
// was `skip · draft` (decide() returns it before any main-dependent fact), yet each re-measure still read receipt · review hold ·
// cell link · name guard (~1 s each). With 218 drafts in the cache, every main land under shared files spent the decide budget on
// drafts and parked ready PRs (06:18Z: 42 parked).
// Scene: each re-measure costs 10 s of tick clock · decide budget 180 s · 40 drafts + 10 ready PRs already decided · main moves under
// every draft's files · 6 new PRs · then a receipt move under every PR (06:41Z: 44 of 96 re-measures were drafts by main/receipt/hold). Done-when: the warm tick re-measures only the new PRs (none parked) · a draft readied re-decides.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncrementalDecideDeps } from './incremental-decide.js';
import { tickLand, type LandDeps, type PrInfo } from './land-graph.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const root = (): string => { const d = mkdtempSync(join(tmpdir(), 'land-draft-mi-')); dirs.push(d); return d; };
const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;
const pr = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({
  number: n, head: sha('a', n), base: 'main', draft: false, state: 'OPEN', title: `feat: #${n}`, author: 'HAND-AGY-3',
  files: [`src/mod-${n}/index.ts`], headRef: `hand/pr-${n}`, ...o,
});

function scene() {
  const stateRoot = root();
  const drafts = Array.from({ length: 40 }, (_, i) => pr(51000 + i, { draft: true, files: ['src/land-graph/land-graph.ts', `src/d-${i}.ts`] }));
  const ready = Array.from({ length: 10 }, (_, i) => pr(51100 + i));
  let prs: PrInfo[] = [...drafts, ...ready];
  let main = sha('m', 1);
  let delta = new Set<string>();
  let clockMs = 0;
  let receiptRev = 0;
  const measured: number[] = [];
  const incremental: IncrementalDecideDeps = {
    mainSha: () => main,
    mainChangedFiles: (from, to) => (from === to ? new Set() : delta),
    receiptFingerprint: (n, h) => `none:${n}:${h.slice(0, 12)}:${receiptRev}`,
  };
  const deps = (): LandDeps => ({
    now: () => new Date('2026-12-17T06:00:00.000Z'), stateRoot, mode: 'shadow', slots: 2,
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    // every re-measure costs 10 s of tick clock (the live HQ paid ~1 s per draft · up to 7 s per PR)
    receipt: (n) => { measured.push(n); clockMs += 10_000; return null; },
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    incremental, clock: () => clockMs, decideBudgetSec: 180,
    decideMainIndependent: ['no-receipt', 'pregate-red', 'review-must-fix', 'waits-on-base'],
  });
  return {
    deps, measured, drafts, ready,
    moveMain: (files: string[]) => { main = sha('m', Number(main.slice(1)) + 1); delta = new Set(files); },
    setPrs: (f: (p: PrInfo[]) => PrInfo[]) => { prs = f(prs); },
    touchReceipts: () => { receiptRev++; },
    reset: () => { measured.length = 0; clockMs = 0; },
  };
}

describe('LAND-DECIDE-DRAFT-MAIN-INDEPENDENT', () => {
  test('a main move under draft files does not re-measure the drafts — the decide budget goes to new PRs', async () => {
    const s = scene();
    for (let i = 0; i < 20; i++) { await tickLand(s.deps()); if (new Set(s.measured).size >= 50) break; }
    for (let i = 0; i < 3; i++) await tickLand(s.deps()); // settle the cache
    s.reset();
    s.moveMain(['src/land-graph/land-graph.ts']);
    const fresh = Array.from({ length: 6 }, (_, i) => pr(51200 + i));
    s.setPrs(p => [...p, ...fresh]);
    const warm = await tickLand(s.deps());
    expect(warm.incremental?.reasons).toEqual({ 'cache-miss': 6 });
    expect([...s.measured].sort((a, b) => a - b)).toEqual(fresh.map(p => p.number));
    expect(warm.budget?.deferredDecides ?? 0).toBe(0);
    expect(warm.decisions.filter(d => /decide budget/.test(d.why ?? ''))).toEqual([]);
  });

  test('a receipt move under every PR re-measures the ready PRs only — a draft verdict never reads a receipt (06:41Z: 12 drafts)', async () => {
    const s = scene();
    for (let i = 0; i < 20; i++) { await tickLand(s.deps()); if (new Set(s.measured).size >= 50) break; }
    for (let i = 0; i < 3; i++) await tickLand(s.deps());
    s.reset();
    s.touchReceipts();
    const warm = await tickLand(s.deps());
    expect(warm.incremental?.reasons).toEqual({ 'receipt-changed': 10 });
    expect([...s.measured].sort((a, b) => a - b)).toEqual(s.ready.map(p => p.number));
  });

  test('a draft readied after a main move re-decides (meta-changed) — the skip is never carried past the draft flag', async () => {
    const s = scene();
    for (let i = 0; i < 20; i++) { await tickLand(s.deps()); if (new Set(s.measured).size >= 50) break; }
    for (let i = 0; i < 3; i++) await tickLand(s.deps());
    s.reset();
    s.moveMain(['src/land-graph/land-graph.ts']);
    const target = s.drafts[0]!.number;
    s.setPrs(p => p.map(x => (x.number === target ? { ...x, draft: false } : x)));
    const warm = await tickLand(s.deps());
    expect(warm.incremental?.reasons).toEqual({ 'meta-changed': 1 });
    expect(s.measured).toEqual([target]);
  });
});
