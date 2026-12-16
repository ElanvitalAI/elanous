// BOTTLENECK-DOCTOR-PARK-INPUT ⊕ PHASE-TARGET-DECIDER-STICKY ⊕ LANDING-AUDIT-CANDIDATES-ONLY — 12-16 KST replay (No shadow mode: the
// scenes walk the live observe() · decide() · activePhase() · candidateRows() the organs run).
// 12-16 07:50Z: lands 5/h · the doctor read the target 50 (OP had set ACCEL --land 30 at 05:51Z; GUARDIAN re-opened ACCEL with the
// standing 50 at 06:15Z) · it cycled land-ratchet ↔ land-merge-conflict (ledger refusal classes) for 14 h while the train held ~200
// heads parked on review core FAIL and Windows real-machine receipts · the landing audit ranked a draft (#46982 «other:draft»), a
// merged PR (#46943 stale-receipt) and the single-PR land graph's own claim park among its top 5.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, type Facts } from './index.js';
import { loadDoctor, observe } from './live.js';
import { auditLanding, candidateRows, classOf, loadAuditPolicy, refusalRows, WINDOW_MS } from '../landing-audit/index.js';
import { activePhase, type PhaseRow } from '../op-phase/index.js';
import { livePhasePolicy, standingTargets } from '../op-phase/live.js';

const config = loadDoctor();
const audit = loadAuditPolicy();
const now = Date.parse('2026-12-16T07:50:15.419Z');
const iso = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
const sha = (n: number) => n.toString(16).padStart(40, 'a');

const reviewFail = (pr: number, minAgo: number) => ({ at: iso(minAgo), event: 'train.parked', pr, head: sha(pr),
  why: 'review hold (queued): review fail by gpt-6.1-terra on this head — blocks until a new PR-own diff clears (or a CROWN/OP waiver)' });
const train = [
  ...[46393, 46872, 46950, 46983, 45636, 46890, 46901, 46902].map((pr, i) => reviewFail(pr, 50 - i)),
  { at: iso(40), event: 'train.park-renew', pr: 46910, head: sha(46910), why: 'review hold (queued): win-real-machine-missing' },
  { at: iso(39), event: 'train.parked', pr: 46911, head: sha(46911), why: 'review hold (queued): win-real-machine-missing' },
  { at: iso(30), event: 'train.parked', pr: 46920, head: sha(46920), why: 'review hold (queued): claimed by the single-PR land graph (landing in flight)' },
  // #46890 was parked, then GitHub merged it outside the train → no standing park
  { at: iso(14), event: 'train.unpark-drop', pr: 46890, why: 'state MERGED' },
  // #46943 landed at 05:4xZ — its earlier refusals are history
  { at: iso(25), event: 'train.landed', pr: 46943, head: sha(46943) },
  { at: iso(20), event: 'train.green-intake-skip', pr: 46982, why: 'draft' },
];
const ledger = [
  { at: iso(55), event: 'decision', action: 'refuse', cls: 'merge-conflict', pr: 43317, head: sha(43317), why: 'merge-tree conflict on base' },
  { at: iso(54), event: 'decision', action: 'refuse', cls: 'merge-conflict', pr: 46950, head: sha(46950), why: 'merge-tree conflict on base' },
  { at: iso(53), event: 'decision', action: 'refuse', cls: 'ratchet-preflight', pr: 46901, head: sha(46901), why: 'ratchet=1' },
  { at: iso(40), event: 'decision', action: 'refuse', cls: 'stale-head', pr: 46943, head: sha(46943), why: 'receipt 7663424b3ff4 ≠ head 8c51e81a8f06' },
  { at: iso(35), event: 'decision', action: 'refuse', cls: 'review-must-fix', pr: 46943, head: sha(46943), why: 'review fail by gpt-6.1-terra on this head' },
  { at: iso(29), event: 'decision', action: 'skip', cls: null, pr: 46982, head: sha(46982), why: 'draft · event: gate-desk-pregate-light' },
  { at: iso(28), event: 'decision', action: 'skip', cls: null, pr: 46982, head: sha(46982), why: 'draft · event: gate-desk-pregate-light' },
];
// the doctor's own readings at 07:50Z (observations.jsonl) — upstream supplied so the land stage is the one judged
const metrics1216: Facts['metrics'] = {
  main_red_not_car: 0, idle_with_work: null, stalled_hands: null, ready_to_claim_per_hour: 40, pregate_waiting: 0, review_tick_health: 0,
  review_held_prs: 3, review_train_waiting: 12, greens_per_hour: 3, judge_queue_median_wait: 487, lands_per_hour: 5, host_load_per_cpu: 0.5,
  test_run_queued: 0, test_run_running: 0, test_run_oldest_wait: 0, test_run_queued_not_running: 0, claim_requests_unanswered: 0,
  'target:greens_per_hour': 10, 'target:lands_per_hour': 30, train_stall_min: 0,
};
const targets30 = { landsPerHour: 30, greensPerHour: 10 };

function scene<T>(run: (root: string) => T | Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'doctor-park-1216-'));
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'train.jsonl'), train.map(r => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), ledger.map(r => JSON.stringify(r)).join('\n') + '\n');
  return Promise.resolve(run(root)).finally(() => rmSync(root, { recursive: true, force: true }));
}

test('S1 · 12-16 replay — standing parks enter the land stage: review-hold (REVIEW-LOOP) outranks the ledger merge-conflict share', () =>
  scene(async root => {
    const observed = await observe(root, now, config, { idle: async () => null, env: {} });
    expect(observed.probes?.review_hold).toMatchObject({ ok: true });
    // 7 review-fail parks (46890 dropped MERGED) · 2 Windows receipt waits · the single-PR claim park is no candidate
    expect(observed.risk.sources.land?.dists.parks).toEqual({ 'review-hold': 7, 'win-real-machine': 2 });
    // the 07:50Z ledger refusal classes (land graph status · the risk snapshot's land.refusals) beside the parks the doctor now reads
    const refusals = { 'merge-conflict': 2, 'ratchet-preflight': 1 };
    const land = { ok: true, error: null, raw: null, fields: {}, dists: { refusals, parks: observed.risk.sources.land!.dists.parks! } };
    const f: Facts = { ...observed, metrics: metrics1216, risk: { ...observed.risk, sources: { ...observed.risk.sources, land } } };
    const d = decide(f, config.policy, config.risk, targets30, config.owners);
    expect(d.candidates.map(c => [c.stage, c.cause_key, c.owner])).toEqual([['land', 'land-park-review-hold', 'REVIEW-LOOP']]);
    // before: no parks dist → the refusal share the doctor cycled on all day
    const blind: Facts = { ...f, risk: { ...f.risk, sources: { ...f.risk.sources, land: { ...land, dists: { refusals } } } } };
    expect(decide(blind, config.policy, config.risk, targets30, config.owners).candidates[0]?.cause_key).toBe('land-merge-conflict');
    console.log(JSON.stringify({ scenario: 'park-input-1216', parks: observed.risk.sources.land?.dists.parks,
      before: 'land-merge-conflict', now: d.candidates.map(c => ({ cause: c.cause_key, owner: c.owner })) }));
  }));

test('S2 · 12-16 phase ledger replay — OP ACCEL --land 30 survives GUARDIAN/COS ACCEL renewals at the standing 50 · ends with its window', () => {
  const policy = livePhasePolicy();
  const d = (id: string, at: string, by: string, land: number, until: string, phase = 'ACCEL') =>
    ({ v: 1, id, type: 'desired', at, by, why: id, phase, targets: { landsPerHour: land, greensPerHour: 10 }, budgets: {}, until, expiresAt: until, decision: 'approved' }) as PhaseRow;
  const rows = [
    d('desired-20261216055109', '2026-12-16T05:51:09.306Z', 'OP', 30, '2026-12-16T13:51:09.306Z'),
    d('desired-20261216061525', '2026-12-16T06:15:25.685Z', 'GUARDIAN', 50, '2026-12-16T08:15:25.685Z'),
    d('desired-20261216071518', '2026-12-16T07:15:18.951Z', 'GUARDIAN', 50, '2026-12-16T09:15:18.951Z'),
    d('desired-20261216071645-auto', '2026-12-16T07:16:45.861Z', 'COS', 50, '2026-12-16T09:15:18.951Z'),
  ];
  const standing = standingTargets();
  expect(activePhase(rows, policy, standing, now).targets.landsPerHour).toBe(30);
  // a later automatic row past the OP window → its own numbers
  const late = [...rows, d('desired-late', '2026-12-16T13:55:00.000Z', 'GUARDIAN', 50, '2026-12-16T15:55:00.000Z')];
  expect(activePhase(late, policy, standing, Date.parse('2026-12-16T14:00:00Z')).targets.landsPerHour).toBe(50);
  // another phase keeps its own targets (SURGE is not ACCEL)
  const surge = [...rows, d('desired-surge', '2026-12-16T07:40:00.000Z', 'GUARDIAN', 60, '2026-12-16T09:40:00.000Z', 'SURGE')];
  expect(activePhase(surge, policy, standing, now).targets.landsPerHour).toBe(60);
});

test('S4 · ACCEL (OP 30) → SURGE → automatic ACCEL — the older OP ACCEL stays history (the stretch since the last switch only)', () => {
  const policy = livePhasePolicy();
  const d = (id: string, at: string, by: string, phase: string, land: number, until: string | null) =>
    ({ v: 1, id, type: 'desired', at, by, why: id, phase, targets: { landsPerHour: land, greensPerHour: 10 }, budgets: {}, until, expiresAt: until, decision: 'approved' }) as PhaseRow;
  const rows = [
    d('op-accel', '2026-12-16T05:00:00.000Z', 'OP', 'ACCEL', 30, null),
    d('g-surge', '2026-12-16T06:00:00.000Z', 'GUARDIAN', 'SURGE', 60, '2026-12-16T07:00:00.000Z'),
    d('g-accel', '2026-12-16T07:10:00.000Z', 'GUARDIAN', 'ACCEL', 50, '2026-12-16T09:10:00.000Z'),
  ];
  expect(activePhase(rows, policy, standingTargets(), now).targets.landsPerHour).toBe(50);
  // a lapse to the default (expired row) cuts the stretch too
  const lapsed = [rows[0]!, { v: 1, id: 'exp', type: 'expired', at: '2026-12-16T06:00:00.000Z', by: 'GUARDIAN', why: 'x', decision: 'expired', of: 'op-accel', phase: 'ACCEL' } as PhaseRow, rows[2]!];
  expect(activePhase(lapsed, policy, standingTargets(), now).targets.landsPerHour).toBe(50);
  // the same stretch: OP 30 then automatic ACCEL → 30
  expect(activePhase([rows[0]!, rows[2]!], policy, standingTargets(), now).targets.landsPerHour).toBe(30);
});

test('S3 · 12-16 07:24Z audit replay — draft #46982 · merged #46943 · single-PR claim park leave the top · counted on `excluded`', () => {
  const window = refusalRows(train, ledger, now - WINDOW_MS(audit), now + 1);
  const { rows, excluded } = candidateRows(window, train, ledger, audit);
  expect(excluded).toEqual({ draft: 2, merged: 3, claimed: 1 });
  expect(rows.some(r => r.pr === 46982 || r.pr === 46943 || r.pr === 46920)).toBe(false);
  const before = auditLanding({ rows: window, prev: [], nowMs: now, policy: audit, upOf: () => null, tickAgeMin: () => 1 });
  expect(before.top.map(t => t.id)).toContain('other:draft');
  const after = auditLanding({ rows, excluded, prev: [], nowMs: now, policy: audit, upOf: () => null, tickAgeMin: () => 1 });
  expect(after.top.map(t => t.id)).not.toContain('other:draft');
  expect(after.top.find(t => t.id === 'stale-receipt')).toBeUndefined();
  expect(after.top.find(t => t.id === 'review-hold')?.prs).not.toContain(46943);
  expect(after.excluded).toEqual({ draft: 2, merged: 3, claimed: 1 });
  // a Windows receipt wait is its own class, not a reviewer's hold
  expect(classOf({ at: now, pr: 1, head: null, source: 'train', cls: null, text: 'review hold (queued): win-real-machine-missing', host: null, shardRed: false, ownerlessCard: false }, audit)).toBe('win-real-machine');
  console.log(JSON.stringify({ scenario: 'audit-candidates-1216', before: before.top.map(t => t.id), after: after.top.map(t => t.id), excluded }));
});
