// BOTTLENECK-DOCTOR-STALE-CAUSE-FU — 12-17 KST replay (No shadow mode: the scenes walk the live observe() · decide() · verify() the
// doctor runs). 12-17 20:45 KST last-tick named land-park-conflict (770 min open · ladder exhausted → OP) while the last hour of
// train.jsonl parked review-hold only: 161 conflict parks from 12-04 never got an unpark row and still counted as standing. The
// exhausted land-ratchet (41 h) and land-merge-conflict (42 h) cases never closed although their refusal classes read 0.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, symptomCount, type Facts } from './index.js';
import { freshParks, loadDoctor, observe, parkClasses } from './live.js';
import { doctorHome, verify, type Episode, type Ports } from './cycle.js';
import { loadAuditPolicy } from '../landing-audit/index.js';

const config = loadDoctor();
const audit = loadAuditPolicy();
const now = Date.parse('2026-12-17T11:45:00.000Z');
const iso = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
const sha = (n: number) => n.toString(16).padStart(40, 'a');
const DAY = 24 * 60;

// 12-04 conflict parks the train never closed (13 days old) ⊕ the last hour: review core FAIL parks renewed every pass
const zombies = [42628, 42534, 42511, 42640, 42666, 42701].map((pr, i) => ({ at: iso(13 * DAY + i), event: 'train.parked', pr, head: sha(pr),
  why: 'needs-merge: conflict in train: merge-tree conflict with main ⊕ main' }));
const live = [47401, 47410, 47422, 47433].map((pr, i) => ({ at: iso(40 - i * 5), event: i % 2 ? 'train.park-renew' : 'train.parked', pr,
  head: sha(pr), why: 'review hold (queued): review fail by gpt-6.1-terra on this head — blocks until a new PR-own diff clears (or a CROWN/OP waiver)' }));
const train = [...zombies, ...live];
const metrics1217: Facts['metrics'] = {
  main_red_not_car: 0, idle_with_work: null, stalled_hands: null, ready_to_claim_per_hour: 40, pregate_waiting: 0, review_tick_health: 0,
  review_held_prs: 4, review_train_waiting: 0, greens_per_hour: 12, judge_queue_median_wait: 30, lands_per_hour: 15, host_load_per_cpu: 0.5,
  test_run_queued: 0, test_run_running: 0, test_run_oldest_wait: 0, test_run_queued_not_running: 0, claim_requests_unanswered: 0,
  'target:greens_per_hour': 10, 'target:lands_per_hour': 30, train_stall_min: 0,
};
const targets30 = { landsPerHour: 30, greensPerHour: 10 };

function scene<T>(run: (root: string) => T | Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'doctor-stale-1217-'));
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'train.jsonl'), train.map(r => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), '');
  return Promise.resolve(run(root)).finally(() => rmSync(root, { recursive: true, force: true }));
}

test('S1 · 12-17 replay — the park distribution is the parks the train still renews: review-hold, not the 12-04 conflict zombies', () =>
  scene(async root => {
    const observed = await observe(root, now, config, { idle: async () => null, env: {} });
    // 출처: #47540 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
    expect(config.policy.park_fresh_min).toBeGreaterThan(0);
    expect(observed.risk.sources.land?.dists.parks).toEqual({ 'review-hold': 4 });
    const land = { ok: true, error: null, raw: null, fields: {}, dists: { refusals: {}, parks: observed.risk.sources.land!.dists.parks! } };
    const f: Facts = { ...observed, metrics: metrics1217, risk: { ...observed.risk, sources: { ...observed.risk.sources, land } } };
    expect(decide(f, config.policy, config.risk, targets30, config.owners).candidates.map(c => c.cause_key)).toEqual(['land-park-review-hold']);
    // before: every standing park counted → the 6 zombies outrank the 4 live review holds (the 12-17 last-tick)
    const parked = new Map(train.map(r => [r.pr, { at: Date.parse(r.at), head: r.head, why: r.why }] as const));
    const blind = parkClasses(freshParks(parked, now, undefined), train, audit);
    expect(blind).toEqual({ 'repair-lane-conflict': 6, 'review-hold': 4 });
    const blindFacts: Facts = { ...f, risk: { ...f.risk, sources: { ...f.risk.sources, land: { ...land, dists: { refusals: {}, parks: blind } } } } };
    expect(decide(blindFacts, config.policy, config.risk, targets30, config.owners).candidates[0]?.cause_key).toBe('land-park-conflict');
  }));

const episode = (cause: string, hoursOpen: number): Episode => ({
  stage: 'land', owner: 'TRAIN-MANAGER', action: 'repair', cause_key: cause, metric: 'lands_per_hour', bound: 30, below: true, score: 1,
  verify: 'lands_per_hour>=30', due_at: iso(hoursOpen * 60 - 30), id: `${cause}@x:rung-4`, opened: now - hoursOpen * 3_600_000,
  failures: 2, checked: now - 3_600_000, state: 'failed', rung: 4, exhausted_requested: true, notified: true, hosts: [],
});

test('S2 · 12-17 replay — an exhausted case whose own evidence reads 0 for N ticks closes as symptom-gone; a live one stays open', () =>
  scene(root => {
    const gone = config.policy.symptom_gone_ticks!;
    expect(gone).toBeGreaterThan(1);
    mkdirSync(doctorHome(root), { recursive: true });
    const state = { episodes: [episode('land-ratchet', 41), episode('land-merge-conflict', 42), episode('land-park-review-hold', 2)], sample: null, missed: 0 };
    writeFileSync(join(doctorHome(root), 'state.json'), JSON.stringify(state));
    const settled: string[] = [];
    const ports: Ports = { prescribe: () => undefined, settle: row => { settled.push(`${row.cause_key}:${row.state}`); }, notice: () => undefined };
    // land.refusals read with neither class · land.parks still holding review-hold — lands 15 < 30 stays red the whole time
    const snapshot = (refusals: Record<string, number> | null) => ({ at: new Date(now).toISOString(), schema: 1, phase: 'doctor', sources: {
      land: { ok: true, error: null, raw: null, fields: {}, dists: { ...(refusals ? { refusals } : {}), parks: { 'review-hold': 4 } } } } });
    const tick = (minutes: number, refusals: Record<string, number> | null) => {
      const facts = { at: now + minutes * 60_000, metrics: metrics1217, risk: snapshot(refusals), overloadedHosts: [], throughputAt: null } as unknown as Facts;
      verify(root, facts, config.policy, ports, cause => {
        const row = config.risk.bottlenecks.find(candidate => candidate.id === cause);
        return row ? symptomCount(row, facts.risk) : null;
      });
      return (JSON.parse(readFileSync(join(doctorHome(root), 'state.json'), 'utf8')) as { episodes: Episode[] }).episodes;
    };
    // an unread source (null) never advances the count; one reading with the class resets it
    tick(0, null);
    tick(10, {});
    tick(20, { 'merge-conflict': 1, 'ratchet-preflight': 2 });
    let rows = tick(30, {});
    expect(rows.map(r => [r.cause_key, r.state, r.symptom_absent])).toEqual([
      ['land-ratchet', 'failed', 1], ['land-merge-conflict', 'failed', 1], ['land-park-review-hold', 'failed', 0]]);
    for (let i = 1; i < gone; i++) rows = tick(30 + i * 10, {});
    const byCause = Object.fromEntries(rows.map(r => [r.cause_key, r]));
    for (const cause of ['land-ratchet', 'land-merge-conflict'])
      expect([byCause[cause]!.state, byCause[cause]!.closed_by]).toEqual(['verified', 'symptom-gone']);
    expect(byCause['land-park-review-hold']!.state).toBe('failed');
    expect(settled.filter(row => row.endsWith(':verified')).sort()).toEqual(['land-merge-conflict:verified', 'land-ratchet:verified']);
  }));

test('S3 · r1 must — an unread source is no symptom reading: missing ledger · stale judge tick leave their dists absent (null)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-stale-unread-'));
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), train.map(r => JSON.stringify(r)).join('\n') + '\n');
    // no land-graph/ledger.jsonl · no judge-butler/last-tick.json
    const observed = await observe(root, now, config, { idle: async () => null, env: {} });
    expect(observed.risk.sources.land?.dists.refusals).toBeUndefined();
    expect(observed.risk.sources.throughput?.dists.judge_reasons).toBeUndefined();
    const ratchet = config.risk.bottlenecks.find(row => row.id === 'land-ratchet')!;
    expect(symptomCount(ratchet, observed.risk)).toBeNull();
    // with the ledger present (empty window) the class reads 0 — a measured absence
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), '');
    expect(symptomCount(ratchet, (await observe(root, now, config, { idle: async () => null, env: {} })).risk)).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('S4 · r1c — park freshness is against now; a ledger silent past park_fresh_min leaves parks unmeasured (null)', async () => {
  const fresh = config.policy.park_fresh_min!;
  // newest ledger row 200 min ago (not silent) · a conflict park 300 min ago · a review park renewed 200 min ago → only the review park
  const root = mkdtempSync(join(tmpdir(), 'doctor-stale-s4-'));
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), '');
    const write = (r: readonly Record<string, unknown>[]) => writeFileSync(join(root, 'land-graph', 'train.jsonl'), r.map(x => JSON.stringify(x)).join('\n') + '\n');
    write([
      { at: iso(300), event: 'train.parked', pr: 47001, head: sha(47001), why: 'needs-merge: conflict in train: merge-tree conflict with main ⊕ main' },
      { at: iso(200), event: 'train.park-renew', pr: 47002, head: sha(47002), why: live[0]!.why },
    ]);
    const quiet = await observe(root, now, config, { idle: async () => null, env: {} });
    expect(quiet.risk.sources.land?.dists.parks).toEqual({ 'review-hold': 1 });
    // stopped past park_fresh_min: no reading — not counted, no symptom, no new cause
    const stopped = await observe(root, now + fresh * 60_000, config, { idle: async () => null, env: {} });
    expect(stopped.risk.sources.land?.dists.parks).toBeUndefined();
    const conflict = config.risk.bottlenecks.find(row => row.id === 'land-park-conflict')!;
    expect(symptomCount(conflict, stopped.risk)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('S5 · r1 edge — a second verify on the same tick does not count the absence twice', () =>
  scene(root => {
    mkdirSync(doctorHome(root), { recursive: true });
    writeFileSync(join(doctorHome(root), 'state.json'), JSON.stringify({ episodes: [episode('land-ratchet', 41)], sample: null, missed: 0 }));
    const ports: Ports = { prescribe: () => undefined, settle: () => undefined, notice: () => undefined };
    const facts = { at: now, metrics: metrics1217, overloadedHosts: [], throughputAt: null,
      risk: { at: new Date(now).toISOString(), schema: 1, phase: 'doctor', sources: { land: { ok: true, error: null, raw: null, fields: {}, dists: { refusals: {} } } } } } as unknown as Facts;
    for (let i = 0; i < 5; i++) verify(root, facts, config.policy, ports, () => 0);
    const rows = (JSON.parse(readFileSync(join(doctorHome(root), 'state.json'), 'utf8')) as { episodes: Episode[] }).episodes;
    expect([rows[0]!.state, rows[0]!.symptom_absent]).toEqual(['failed', 1]);
  }));
