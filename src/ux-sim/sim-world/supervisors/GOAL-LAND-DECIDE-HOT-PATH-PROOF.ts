// LAND-DECIDE-HOT-PATH (0.4.16 · 12-15 08:02 land tick: decideMs 194,751 · 08:16: 242,383 with 37 PRs budget-parked, against
// decide_budget_sec 180). A read-only replay of the HQ land state measured the decide pass by reader (src/land-graph/decide-steps.ts):
// `focused` — 26 calls · 11.3 s, every one an ssh to the receipt host — re-asked the same raws on every tick, because a receipt dir
// re-gated under the same name kept an earlier run's focused.raw that never verifies: the mirror write failed on it, and a host
// RAW-MISSING was never remembered. Scene (fixture of 50 queued PRs on a stale-mirror receipt layout):
//   C1 · the second tick asks no receipt host (the verified raw is mirrored beside the stale copy · RAW-MISSING is remembered) and
//        last-tick.json names the decide steps (phases ⊕ per-reader ms/calls) under the 180 s budget;
//   E1 · decision parity — the warm tick decides every PR exactly as the cold tick (the old path's per-tick answers) · a PR whose head
//        moved is re-decided on its new head, its cache entry is not reused;
//   U1 · test universe, synthetic receipts only (no live host is asked).
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IncrementalDecideDeps } from '../../../land-graph/incremental-decide.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { readFocused, type RemoteGrep } from '../../../land-graph/receipt-evidence.js';
import type { SimWorldScenario } from '../types.js';

const N = 50;
const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;
type Group = 'stale-ok' | 'stale-missing' | 'fresh-ok';
/** 20 stale mirrors whose host still has the raw · 15 stale mirrors whose host swept it · 15 receipts with no local copy. */
const groupOf = (i: number): Group => (i < 20 ? 'stale-ok' : i < 35 ? 'stale-missing' : 'fresh-ok');

export interface HotPathFixture {
  prs: PrInfo[];
  receipts: Map<number, Receipt>;
  remote: RemoteGrep;
  asked: () => number;
  deps(o?: { incremental?: IncrementalDecideDeps }): LandDeps;
}

/** The 50-PR fixture: receipt dirs under `root`, a counting host (never a real ssh). */
export function hotPathFixture(root: string): HotPathFixture {
  const prs: PrInfo[] = []; const receipts = new Map<number, Receipt>(); const raws = new Map<string, string | null>();
  for (let i = 0; i < N; i++) {
    const n = 71_000 + i; const head = sha('a', n);
    prs.push({ number: n, head, base: 'main', draft: false, state: 'OPEN', title: `feat: hot path #${n}`, author: 'HAND-FIXTURE', files: [`src/mod-${n}/index.ts`], headRef: `hand/hot-${n}` });
    const raw = `bun test\n ${3 + (i % 5)} pass\n ${i % 7 === 3 ? 1 : 0} fail\n`;
    const dir = join(root, 'receipts', `${n}-${head.slice(0, 12)}-fixture`); mkdirSync(dir, { recursive: true });
    const g = groupOf(i);
    // a re-gated dir keeps the earlier run's raw under the same name — it never verifies against this receipt
    if (g !== 'fresh-ok') writeFileSync(join(dir, 'focused.raw'), `earlier run of ${n}\n 9 pass\n 0 fail\n`);
    const rawDir = `/tmp/res-fixture-${n}`;
    raws.set(rawDir, g === 'stale-missing' ? null : raw);
    receipts.set(n, { dir, head, host: 'fixture-host', rawDir, focused: [`src/mod-${n}/index.test.ts`], focusedSha: createHash('sha256').update(raw).digest('hex'), focusedExit: i % 7 === 3 ? 1 : 0 });
  }
  let asked = 0;
  const remote: RemoteGrep = (_host, rawDir) => {
    asked++;
    const raw = raws.get(rawDir);
    return raw == null ? { ok: false, stdout: 'RAW-MISSING', missing: true } : { ok: true, stdout: raw, missing: false };
  };
  const deps = (o: { incremental?: IncrementalDecideDeps } = {}): LandDeps => ({
    now: () => new Date('2026-12-15T00:00:00.000Z'), stateRoot: root, mode: 'shadow', slots: N,
    listPrs: async () => prs.map(p => ({ ...p })), prNow: async n => prs.find(p => p.number === n) ?? null,
    receipt: (n, head) => { const r = receipts.get(n); return r && r.head === head ? r : null; },
    olderReceiptHead: () => null, focused: r => readFocused(r, remote), security: () => [],
    land: async () => { throw new Error('shadow fixture never lands'); }, post: () => {}, record: () => {},
    decideBudgetSec: 180, ...(o.incremental ? { incremental: o.incremental } : {}),
  });
  return { prs, receipts, remote, asked: () => asked, deps };
}

const view = (ds: ReadonlyArray<{ pr: number; head: string; action: string; cls?: string; why: string }>): string[] =>
  ds.map(d => `${d.pr}@${d.head.slice(0, 12)} ${d.action}${d.cls ? ` ${d.cls}` : ''} · ${d.why}`).sort();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-DECIDE-HOT-PATH-PROOF',
  title: 'The land decide pass reads each receipt raw once (no host re-ask on the next tick), decides exactly as before, and names its steps',
  async run(ctx) {
    const fails: string[] = [];
    // ── C1 ⊕ E1 parity: every PR re-measured (no incremental cache) on a cold tick, then on a warm one ──
    const fx = hotPathFixture(join(ctx.universeRoot, 'parity'));
    const cold = await tickLand(fx.deps());
    const askedCold = fx.asked();
    const warm = await tickLand(fx.deps());
    const askedWarm = fx.asked() - askedCold;
    const lastTick = JSON.parse(readFileSync(join(ctx.universeRoot, 'parity', 'land-graph', 'last-tick.json'), 'utf8')) as {
      phases?: { decideMs?: number }; decideSteps?: { phases?: Record<string, number>; deps?: Record<string, { n: number; ms: number }>; top?: string };
    };
    const coldView = view(cold.decisions); const warmView = view(warm.decisions);
    const ours = (v: string[]) => v.filter(l => /^710\d\d@/u.test(l));
    if (ours(coldView).length !== N) fails.push(`cold tick decided ${ours(coldView).length}/${N}`);
    if (JSON.stringify(ours(coldView)) !== JSON.stringify(ours(warmView))) fails.push(`decision parity broken: ${ours(coldView).filter(l => !warmView.includes(l)).slice(0, 3).join(' | ')}`);
    if (askedCold === 0) fails.push('cold tick asked no host (fixture did not exercise the remote read)');
    if (askedWarm !== 0) fails.push(`warm tick asked the receipt host ${askedWarm}× (stale mirror / RAW-MISSING not remembered)`);
    const unreadable = cold.decisions.filter(d => d.cls === 'focused-unreadable').length;
    if (unreadable !== 15) fails.push(`swept raws under a stale copy must stay unreadable on both ticks (got ${unreadable}/15)`);
    const steps = lastTick.decideSteps;
    if (!steps?.phases || typeof steps.phases.loop !== 'number' || typeof steps.phases.order !== 'number') fails.push(`last-tick.json decideSteps phases missing: ${JSON.stringify(steps?.phases ?? null)}`);
    if (!steps?.deps?.focused || steps.deps.focused.n < N) fails.push(`last-tick.json decideSteps.deps.focused missing or short: ${JSON.stringify(steps?.deps?.focused ?? null)}`);
    if (!steps?.top) fails.push('last-tick.json decideSteps.top missing');
    if (!((lastTick.phases?.decideMs ?? Infinity) < 180_000)) fails.push(`decide over the 180 s budget: ${lastTick.phases?.decideMs}`);

    // ── E1 · a cache entry for a PR whose head changed is not reused ──
    const fx2 = hotPathFixture(join(ctx.universeRoot, 'cache'));
    const incremental: IncrementalDecideDeps = {
      mainSha: () => sha('m', 1), mainChangedFiles: () => new Set(),
      receiptFingerprint: (n, h) => `fixture:${n}:${h.slice(0, 12)}`, holdFingerprint: () => 'hold:0',
    };
    await tickLand(fx2.deps({ incremental }));
    const moved = fx2.prs[7]!; const newHead = sha('b', moved.number); moved.head = newHead;
    const after = await tickLand(fx2.deps({ incremental }));
    const movedDec = after.decisions.find(d => d.pr === moved.number);
    if (after.incremental?.reasons?.['head-changed'] !== 1) fails.push(`head-changed re-measures: ${JSON.stringify(after.incremental?.reasons ?? null)}`);
    // focused-unreadable verdicts are re-measured every tick by design (forceDirty) — every other unchanged PR is a cache hit
    const forced = after.incremental?.reasons?.forced ?? 0;
    if (forced !== 15 || after.incremental?.reused !== N - 1 - forced) fails.push(`reused ${after.incremental?.reused} · forced ${forced} (want ${N - 16} · 15)`);
    if (!movedDec || movedDec.head !== newHead || movedDec.action === 'land') fails.push(`moved PR reused its old verdict: ${JSON.stringify(movedDec ?? null)}`);

    ctx.recorder.event('land.decide.hot-path', { askedCold, askedWarm, unreadable, top: steps?.top ?? null, reasons: after.incremental?.reasons ?? null, moved: movedDec ? `${movedDec.action} ${movedDec.cls ?? ''}` : null });
    return fails.length ? { ok: false, diff: fails.join('\n') } : { ok: true };
  },
}];
