// LAND-SUPPLY-BUDGET-PARKED (12-10 13:5x KST 실측): four ready heads (#44739 · #44688 · #44714 resolved their conflicts and pushed,
// #45002 pushed) sat «decide budget 180 s spent · re-decide next tick» tick after tick with no same-head receipt — the LAND-30
// receipt supply lives behind the decide, so no pregate-light was asked while the pregate lane idled (room 9 · queue 1).
// Scene: 40 ready PRs, each re-measure costs 10 s of tick clock · decide budget 180 s · half carry a same-head GREEN on disk.
// Done-when: tick 1 parks without speculative supply · tick 2 supplies exactly the re-parked heads with no same-head receipt
// (never a head with GREEN · never a draft) · the per-tick cap holds · a second tick re-uses the desk identity (no new job).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncrementalDecideDeps } from './incremental-decide.js';
import { tickLand, type LandDeps, type PrInfo } from './land-graph.js';
import type { ReceiptRehome } from './receipt-rehome.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const sha = (n: number): string => `a${String(n).padStart(39, '0')}`;
const pr = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({
  number: n, head: sha(n), base: 'main', draft: false, state: 'OPEN', title: `feat: #${n}`, author: 'HAND-AGY-3',
  files: [`src/mod-${n}/index.ts`], headRef: `hand/pr-${n}`, ...o,
});

function scene(perTickMax: number) {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-supply-parked-')); dirs.push(stateRoot);
  const prs = Array.from({ length: 40 }, (_, i) => pr(60000 + i, i === 39 ? { draft: true } : {}));
  const green = new Set(prs.filter(p => p.number % 2 === 0).map(p => p.number));
  let clockMs = 0;
  const jobs = new Map<string, { status: string }>();
  const supplied: Array<{ pr: number; why: string }> = [];
  const rehome: ReceiptRehome = {
    perTickMax,
    stranded: () => ({ stranded: false, why: 'test' }),
    open: (n, h) => { const j = jobs.get(`${n}:${h}`); return j && j.status === 'queued' ? { key: `k-${n}`, pr: n, head: h, status: 'queued', rc: null } : null; },
    submit: (n, h, why) => {
      const k = `${n}:${h}`; const had = jobs.has(k);
      if (!had) { jobs.set(k, { status: 'queued' }); supplied.push({ pr: n, why }); }
      return { key: `k-${n}`, reused: had, terminal: false, status: 'queued' };
    },
    collect: () => [],
  };
  // the live fingerprint shape (src/cli/land-graph-cli.ts): g:<pr>-<h12>-<host> for a same-head GREEN dir
  const incremental: IncrementalDecideDeps = {
    mainSha: () => sha(1),
    mainChangedFiles: () => new Set(),
    receiptFingerprint: (n, h) => `verified-receipts|${green.has(n) ? `g:${n}-${h.slice(0, 12)}-msb1:1:1` : ''}||rev:0|tri:0|led:x`,
  };
  const deps = (): LandDeps => ({
    now: () => new Date('2026-12-10T05:00:00.000Z'), stateRoot, mode: 'live', slots: 0,
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    // every re-measure costs 10 s · the GREEN half is measured too (slots 0 → nothing lands)
    receipt: () => { clockMs += 10_000; return null; },
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    incremental, clock: () => clockMs, decideBudgetSec: 180, rehome,
  });
  return { deps, supplied, green, prs, reset: () => { clockMs = 0; } };
}

const parkedSupply = (s: { supplied: Array<{ pr: number; why: string }> }) => s.supplied.filter(x => x.why.includes('decide budget parked'));

describe('LAND-SUPPLY-BUDGET-PARKED', () => {
  test('a head re-parked by the decide budget with no same-head receipt gets its one pregate-light', async () => {
    const s = scene(50);
    const t1 = await tickLand(s.deps());
    // 40 heads · 10 s each · 180 s → 18 measured, 22 parked (the scene's own arithmetic)
    expect(t1.budget?.deferredDecides).toBe(22);
    expect(parkedSupply(s)).toEqual([]); // first park: the next tick decides it first — no speculative gate
    s.reset();
    const t2 = await tickLand(s.deps());
    const reparked = t2.decisions.filter(d => /decide budget/.test(d.why ?? '')).map(d => d.pr);
    const wasParked = new Set(t1.decisions.filter(d => /decide budget/.test(d.why ?? '')).map(d => d.pr));
    const want = reparked.filter(n => wasParked.has(n) && !s.green.has(n) && !s.prs.find(p => p.number === n)!.draft);
    // tick 2 decides the 22 parked first — since LAND-DECIDE-BUDGET-STARVATION the GREEN ones (cars that can land) ahead of the rest;
    // of the heads it parks again, #60033 · #60035 · #60037 are the ready ones without a same-head GREEN
    expect(want).toEqual([60033, 60035, 60037]);
    expect(parkedSupply(s).map(x => x.pr).sort()).toEqual([...want].sort());
    expect(parkedSupply(s).some(x => s.green.has(x.pr))).toBe(false);
    expect(parkedSupply(s).some(x => x.pr === 60039)).toBe(false);
    // a third tick re-uses the open desk job (one job per pr ⊕ head)
    s.reset();
    const t3 = await tickLand(s.deps());
    expect(parkedSupply(s).filter(x => want.includes(x.pr)).length).toBe(want.length);
    expect(t3.rehome?.outcomes.filter(o => want.includes(o.pr)).every(o => o.action === 'in-flight')).toBe(true);
  });

  test('the per-tick cap bounds the parked supply', async () => {
    const s = scene(1);
    await tickLand(s.deps()); s.reset();
    const t2 = await tickLand(s.deps());
    expect(t2.rehome?.requested).toBe(1);
    expect(t2.rehome?.outcomes.some(o => o.action === 'capped')).toBe(true);
  });
});

test('budget-parked supply does not request blocked heads', async () => {
  const s = scene(50);
  await tickLand(s.deps());
  s.reset();
  const deps = s.deps();
  s.prs.find(p => p.number === 60033)!.headMove = 'CONFLICTING';
  const { setHold } = await import('./land-graph.js');
  setHold(deps.stateRoot, 60035, 'wait', 'DIRECTOR');
  deps.reviewHold = p => p.number === 60037
    ? { admit: false, cls: 'review-fail', why: 'failed on current head' }
    : { admit: true, via: 'clear', why: 'clear' };
  const result = await tickLand(deps);
  for (const n of [60033, 60035, 60037, 60039]) {
    expect(result.decisions.find(d => d.pr === n)?.why).toContain('decide budget');
    expect(parkedSupply(s).map(x => x.pr)).not.toContain(n);
  }
});
