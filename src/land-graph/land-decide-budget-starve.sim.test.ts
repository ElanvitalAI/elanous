// LAND-DECIDE-BUDGET-STARVE (12-09 census · 대표 delegated): the land tick's decide pass ran out of its 180 s budget every tick —
// 349 of 562 unlanded PRs' last verdict «decide budget 180 s spent · re-decide next tick». Measured on the live HQ (08:4x KST):
//   - 40 stacked PRs were «forced» every tick (basePr !== null forced a re-measure even when the base had not moved);
//   - 156 of 291 dirty PRs were dirty only because main moved under their files — 47 of them on a verdict main cannot change
//     (no-receipt · pregate-red · review-must-fix);
//   - one re-measure paid 17–40 s in the receipt identity kit (ensure · rev-parse ×2 · merge-base for both heads, the current head
//     once per older review), so ~12 PRs fit in a tick and new PRs (cache-miss) waited behind the same forced ones forever.
// Scene: a tick clock where each re-measure costs 10 s · decide budget 180 s · 40 stacked + 30 «no-receipt, main touched» PRs
// already decided · 6 new PRs. Done-when: the warm tick re-measures only the new PRs (none parked) · a base move still re-decides.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReceiptIdentity, type ReceiptIdentityPolicy } from '../kit/receipt-identity/index.js';
import type { IncrementalDecideDeps } from './incremental-decide.js';
import { tickLand, type BasePrInfo, type LandDeps, type PrInfo } from './land-graph.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const root = (): string => { const d = mkdtempSync(join(tmpdir(), 'land-starve-')); dirs.push(d); return d; };
const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;
const pr = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({
  number: n, head: sha('a', n), base: 'main', draft: false, state: 'OPEN', title: `feat: #${n}`, author: 'HAND-AGY-3',
  files: [`src/mod-${n}/index.ts`], headRef: `hand/pr-${n}`, ...o,
});

function scene(opts: { mainIndependent?: readonly string[] }) {
  const stateRoot = root();
  const parent = pr(50000);
  const stacked = Array.from({ length: 40 }, (_, i) => pr(50100 + i, { base: parent.headRef! }));
  const noReceipt = Array.from({ length: 30 }, (_, i) => pr(50200 + i));
  let prs: PrInfo[] = [parent, ...stacked, ...noReceipt];
  let main = sha('m', 1);
  let delta = new Set<string>();
  let clockMs = 0;
  const measured: number[] = [];
  let baseState: BasePrInfo = { state: 'OPEN', number: parent.number };
  const incremental: IncrementalDecideDeps = {
    mainSha: () => main,
    mainChangedFiles: (from, to) => (from === to ? new Set() : delta),
    receiptFingerprint: (n, h) => `none:${n}:${h.slice(0, 12)}`,
  };
  const deps = (): LandDeps => ({
    now: () => new Date('2026-12-09T00:00:00.000Z'), stateRoot, mode: 'shadow', slots: 2,
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    // every re-measure costs 10 s of tick clock (the live HQ paid 10–70 s)
    receipt: (n) => { measured.push(n); clockMs += 10_000; return null; },
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    // the parent PR is in the open list → OPEN; the scene drives a base merge through basePrState after the parent closes
    basePrState: () => baseState,
    incremental, clock: () => clockMs, decideBudgetSec: 180,
    ...(opts.mainIndependent ? { decideMainIndependent: opts.mainIndependent } : {}),
  });
  return {
    deps, measured, stacked, noReceipt, parent,
    moveMain: (files: string[]) => { main = sha('m', Number(main.slice(1)) + 1); delta = new Set(files); },
    addPrs: (more: PrInfo[]) => { prs = [...prs, ...more]; },
    mergeParent: () => { prs = prs.filter(p => p.number !== parent.number); baseState = { state: 'MERGED', number: parent.number, head: parent.head }; },
    reset: () => { measured.length = 0; clockMs = 0; },
  };
}

describe('LAND-DECIDE-BUDGET-STARVE', () => {
  test('a warm tick spends the decide budget on new PRs — not on unchanged stacks or main moves a verdict cannot feel', async () => {
    const s = scene({ mainIndependent: ['no-receipt', 'pregate-red', 'review-must-fix'] });
    // cold: no budget yet in effect for the seed (each tick re-decides until the cache is full)
    for (let i = 0; i < 20 && s.measured.length < 71; i++) await tickLand(s.deps());
    s.reset();
    // main moves under every no-receipt PR's files · 6 new PRs arrive
    s.moveMain(s.noReceipt.map(p => p.files[0]!));
    const fresh = Array.from({ length: 6 }, (_, i) => pr(50300 + i));
    s.addPrs(fresh);
    const warm = await tickLand(s.deps());
    expect(warm.incremental?.reasons).toEqual({ 'cache-miss': 6 });
    expect([...s.measured].sort((a, b) => a - b)).toEqual(fresh.map(p => p.number));
    expect(warm.budget?.deferredDecides ?? 0).toBe(0);
    expect(warm.decisions.filter(d => /decide budget/.test(d.why ?? ''))).toEqual([]);
    expect(warm.decisions.find(d => d.pr === s.stacked[0]!.number)?.why).toContain('base');
  });

  test('without the policy the same main move still re-measures the no-receipt PRs (old rule kept when the knob is absent)', async () => {
    const s = scene({});
    for (let i = 0; i < 20 && s.measured.length < 71; i++) await tickLand(s.deps());
    s.reset();
    s.moveMain([s.noReceipt[0]!.files[0]!]);
    const warm = await tickLand(s.deps());
    expect(warm.incremental?.reasons).toEqual({ 'main-touched-files': 1 });
  });

  test('a stacked PR re-decides once its base PR merges (the base fingerprint moved) — and only then', async () => {
    const s = scene({ mainIndependent: ['no-receipt'] });
    for (let i = 0; i < 20 && s.measured.length < 71; i++) await tickLand(s.deps());
    s.reset();
    const quiet = await tickLand(s.deps());
    expect(quiet.incremental?.evaluated ?? 0).toBe(0);
    s.mergeParent();
    const moved = await tickLand(s.deps());
    expect(s.measured.filter(n => n >= 50100 && n < 50140).length).toBeGreaterThan(0);
    expect(moved.decisions.some(d => d.pr === s.stacked[0]!.number)).toBe(true);
  });
});

describe('LAND-DECIDE-BUDGET-STARVE · receipt identity', () => {
  const POLICY = { mainRef: 'origin/main', whitespaceCounts: false, carry: { 'pregate-green': true, 'review-clear': true, 'review-fail': true, waiver: true } } as unknown as ReceiptIdentityPolicy;
  const H = (n: number) => sha('c', n);
  const MB = sha('b', 1);
  const fakeGit = () => {
    const calls: string[] = [];
    const git = (args: string[]) => {
      calls.push(args[0]!);
      if (args[0] === 'rev-parse') return { status: 0, stdout: `${args[2] === 'origin/main^{commit}' ? sha('d', 1) : args[2]!.replace('^{commit}', '')}\n`, stderr: '' };
      if (args[0] === 'merge-base') return { status: 0, stdout: `${MB}\n`, stderr: '' };
      if (args[0] === 'diff') return { status: 0, stdout: 'diff --git a/x b/x\n+++ b/x\n+same line\n', stderr: '' };
      if (args[0] === 'patch-id') return { status: 0, stdout: `${sha('e', 1)} ${sha('0', 0)}\n`, stderr: '' };
      if (args[0] === 'cat-file') return { status: 0, stdout: '', stderr: '' };
      return { status: 1, stdout: '', stderr: 'no' };
    };
    return { calls, git };
  };

  test('the current head is measured once per main sha — not once per older review it is compared with', () => {
    const g = fakeGit();
    const id = createReceiptIdentity({ git: g.git as never, policy: () => POLICY, ensure: () => { g.calls.push('ensure'); } });
    // #48918 (LAND-OVERLAP-ONE-FUNCTION): review-clear also reads main overlap on top of identity — these two tests count the identity
    // measurement only, so they carry a kind that is identity alone (pregate-green).
    for (let i = 2; i < 12; i++) expect(id.carries('pregate-green', H(i), H(1)).same).toBe(true);
    // 11 distinct heads → 11 merge-bases (the old code paid 20: the current head again for every older head)
    expect(g.calls.filter(c => c === 'merge-base').length).toBe(11);
    expect(g.calls.filter(c => c === 'ensure').length).toBe(11);
  });

  test('a second tick process reads the (head, main sha) identity back from the store — 0 merge-base while main has not moved', () => {
    const disk = new Map<string, unknown>();
    const store = { get: (k: string) => disk.get(k) as never, set: (k: string, v: unknown) => { disk.set(k, v); } };
    const a = fakeGit();
    createReceiptIdentity({ git: a.git as never, policy: () => POLICY, store }).carries('pregate-green', H(2), H(1));
    const b = fakeGit();
    expect(createReceiptIdentity({ git: b.git as never, policy: () => POLICY, store }).carries('pregate-green', H(2), H(1)).same).toBe(true);
    expect(b.calls.filter(c => c === 'merge-base').length).toBe(0);
  });

  test('a head found unreadable is not fetched again by the next tick process inside the retry window', () => {
    const miss = new Map<string, number>();
    const missStore = { get: (k: string) => miss.get(k), set: (k: string, at: number) => { miss.set(k, at); } };
    const broken = () => { const calls: string[] = []; return { calls, git: (args: string[]) => { calls.push(args[0]!); return { status: 1, stdout: '', stderr: 'gone' }; } }; };
    const a = broken();
    createReceiptIdentity({ git: a.git as never, policy: () => POLICY, missStore, ensure: () => { a.calls.push('ensure'); } }).of(H(9));
    expect(a.calls).toContain('ensure');
    const b = broken();
    const r = createReceiptIdentity({ git: b.git as never, policy: () => POLICY, missStore, ensure: () => { b.calls.push('ensure'); } }).of(H(9));
    expect(r.ok).toBe(false);
    expect(b.calls.filter(c => c === 'ensure' || c === 'merge-base').length).toBe(0);
  });
});
