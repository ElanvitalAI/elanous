// SIM-WORLD supervisors · LAND-30-RECEIPT-SUPPLY — GOAL-LAND-30-RECEIPT-SUPPLY-PROOF (contract C1 · E1 · E2 · U1).
// Test universe: a ready (non-draft, base main) PR with no same-head receipt, and one whose only receipt is an older head,
// go through the REAL land tick (tickLand) and the REAL rehome desk (rehomeDesk). Each gets exactly one pregate-light job;
// a second tick reuses it. A RED/spent identity is not submitted again. Many heads in one tick stop at the per-tick cap.
// LLM 0 · no network · literal expectations.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { hostUnavailable, strandedReceipts } from '../../../land-graph/receipt-rehome.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });
const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const LEDGER = [
  { host: 'office-a', health: 'unhealthy' as const, note: 'Connection closed' },
  { host: 'cloud-c', health: 'healthy' as const, note: null },
];
const unavailable = (h: string) => hostUnavailable(h, LEDGER);
const KINDS = parseJobKinds(`version: 1
kinds:
  pregate-light:
    dedupe: [pr, head]
    lane: pregate
    slots: 1
    timeout_min: 15
    priority: 2
    min_share: 1
    retry_after_min: 60
    max_attempts: 2
desk:
  # source: graphs/policies/job-kinds.yaml
  overrun_multiplier: 1.5
  lost_grace_min: 2
  keep_done_min: 1440
  submit_per_tick_max: 40
`);

function prOf(number: number, head: string): PrInfo {
  return { number, head, base: 'main', draft: false, state: 'OPEN', title: 't', author: 'TC', files: ['src/x.ts'] };
}

function world(prs: PrInfo[], receipt: LandDeps['receipt'], perTickMax: number) {
  const root = mkdtempSync(join(tmpdir(), 'sim-land-30-'));
  const org = join(root, 'federation.yaml');
  writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
  const store = fileDeskStore(join(root, 'gate-desk'), () => Date.parse('2026-12-09T11:00:00Z'));
  const stranded = (pr: number) => strandedReceipts({
    receipts: [{ host: 'cloud-c', localRaw: false }], pregateHosts: ['cloud-c'], unavailable,
  });
  const rehome = rehomeDesk(store, KINDS, perTickMax, stranded, () => Date.parse('2026-12-09T11:00:00Z'));
  const deps: LandDeps = {
    now: () => new Date('2026-12-09T11:00:00Z'), stateRoot: root, mode: 'live', slots: 2, org: { path: org },
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    receipt, olderReceiptHead: () => null,
    focused: () => 'unreadable', security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, rehome,
  };
  return { store, deps };
}

/** C1 · U1: no same-head receipt → one pregate-light; the next tick reuses that job. */
async function noReceiptOnce(): Promise<SimWorldScenarioOutcome> {
  const pr = prOf(44761, HEAD);
  const { store, deps } = world([pr], () => null, 8);
  const t1 = await tickLand(deps);
  const jobs = store.list();
  if (jobs.length !== 1 || jobs[0]!.kind !== 'pregate-light' || jobs[0]!.params.pr !== '44761' || jobs[0]!.params.head !== HEAD) {
    return fail('C1-not-one-pregate', jobs.map(j => [j.kind, j.params.pr, j.params.head]));
  }
  const d1 = t1.decisions.find(d => d.pr === 44761);
  if (!d1 || d1.action !== 'wait' || d1.cls !== 'no-receipt' || !d1.why.includes('receipt supply: no same-head receipt')) {
    return fail('C1-decision', d1);
  }
  if (d1.next?.owner !== 'land-graph' || d1.next.action !== 're-gate on an available host (gate desk)') return fail('C1-next', d1.next);
  const t2 = await tickLand(deps);
  if (store.list().length !== 1 || t2.rehome?.outcomes[0]?.action !== 'in-flight') return fail('U1-second-tick-not-reused', { n: store.list().length, action: t2.rehome?.outcomes[0]?.action });
  return { ok: true };
}

/** C1 stale-head face: only an older head's receipt → one pregate-light for the current head. */
async function staleHeadOnce(): Promise<SimWorldScenarioOutcome> {
  const pr = prOf(44762, HEAD);
  const { store, deps } = world([pr], () => null, 8);
  deps.olderReceiptHead = () => OLD;
  const t1 = await tickLand(deps);
  const jobs = store.list();
  if (jobs.length !== 1 || jobs[0]!.params.head !== HEAD) return fail('stale-not-one', jobs.map(j => j.params.head));
  const d1 = t1.decisions.find(d => d.pr === 44762);
  if (!d1 || d1.cls !== 'stale-head' || !d1.why.includes('receipt supply:')) return fail('stale-decision', d1);
  return { ok: true };
}

/** E1: a spent (terminal) identity is not submitted again. */
async function spentNotResubmitted(): Promise<SimWorldScenarioOutcome> {
  const pr = prOf(44763, HEAD);
  const { store, deps } = world([pr], () => null, 8);
  await tickLand(deps);
  for (const j of store.list()) store.remove(j.key);
  const t2 = await tickLand(deps);
  if (store.list().length !== 0) return fail('E1-resubmitted', store.list().length);
  if (t2.rehome?.outcomes[0]?.action !== 'spent') return fail('E1-not-spent', t2.rehome?.outcomes[0]);
  return { ok: true };
}

/** E2: more no-receipt heads than the per-tick cap → the cap holds; the next tick takes the rest. */
async function capHolds(): Promise<SimWorldScenarioOutcome> {
  const perTickMax = 8;
  const prs = Array.from({ length: perTickMax + 2 }, (_, i) => prOf(44800 + i, HEAD));
  const { store, deps } = world(prs, () => null, perTickMax);
  const t1 = await tickLand(deps);
  if (store.list().length !== perTickMax) return fail('E2-cap', store.list().length);
  const capped = t1.rehome?.outcomes.filter(o => o.action === 'capped').length ?? 0;
  if (capped !== 2) return fail('E2-capped-count', { capped, requested: t1.rehome?.requested });
  await tickLand(deps);
  if (store.list().length !== perTickMax + 2) return fail('E2-next-tick', store.list().length);
  return { ok: true };
}

/** Failure path: a desk that throws is recorded and does not throw out of the tick. */
async function deskDownRecorded(): Promise<SimWorldScenarioOutcome> {
  const pr = prOf(44764, HEAD);
  const { deps } = world([pr], () => null, 8);
  const rehome = deps.rehome!;
  rehome.submit = () => { throw new Error('desk down'); };
  const t = await tickLand(deps);
  const o = t.rehome?.outcomes.find(x => x.pr === 44764);
  if (!o || o.action !== 'error' || !o.why.includes('desk down')) return fail('desk-down-not-recorded', o);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-30-RECEIPT-SUPPLY-PROOF',
  title: 'A ready head with no same-head receipt gets one pregate-light from the land tick; a second tick reuses it; a spent identity and the per-tick cap are not exceeded',
  async run() {
    for (const step of [noReceiptOnce, staleHeadOnce, spentNotResubmitted, capHolds, deskDownRecorded]) {
      const out = await step();
      if (!out.ok) return out;
    }
    return { ok: true };
  },
}];
