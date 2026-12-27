// BOTTLENECK-DOCTOR-FRONT-RED-ORDER — 12-13 15:20 KST: lands 9/50 (red) · greens 0/10 (red) · the landing audit's first class
// review-hold 32 (18 PRs) — and the doctor prescribed greens_per_hour (judge) for 2 h. Two defects: the order put judge (greens =
// cells signed AFTER they land) before land, and the review stage's only check was a liveness reading (review_tick_health 0 all day)
// with no load at the land door. Scenes: the 12-13 replay → review-hold / REVIEW-LOOP · land red + greens red with few review holds →
// land (never judge) · land at target → judge still named · the measurement = the landing audit's own classifier.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { decide, draft, MINUTE, type Facts } from './index.js';
import { loadDoctor, observe, reviewHeldPrs } from './live.js';
import { loadAuditPolicy, WINDOW_MS } from '../landing-audit/index.js';
import { diagnoseBottleneck } from '../../cli/op-elan-bottleneck-doctor.js';
import { situationDir } from '../liaison/live.js';
import { stageLedgerPath } from '../stage-ledger/index.js';

const config = loadDoctor();
const { policy } = config;
const pick = (f: Facts, p = policy) => decide(f, p, config.risk, config.targets, config.owners);
const replay = JSON.parse(readFileSync(join(import.meta.dir, 'front-red-1213.fixture.json'), 'utf8')) as {
  at: string; said: string; metrics: Facts['metrics']; train: Record<string, unknown>[]; ledger: Record<string, unknown>[];
};
const now = Date.parse(replay.at);

function facts(metrics: Facts['metrics'], sources: Facts['risk']['sources'] = {}, at = now): Facts {
  return { at, throughputAt: new Date(at).toISOString(), overloadedHosts: [], metrics,
    risk: { at: new Date(at).toISOString(), schema: 'risk-phase@1', phase: 'front-red', sources } };
}
function scene<T>(name: string, run: (root: string) => T | Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), `doctor-front-${name}-`));
  return Promise.resolve(run(root)).finally(() => rmSync(root, { recursive: true, force: true }));
}
function ledgers(root: string, train: readonly unknown[], ledger: readonly unknown[]) {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'train.jsonl'), train.map(r => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), ledger.map(r => JSON.stringify(r)).join('\n') + '\n');
}

test('policy: judge (greens on landed cells) comes after land · the review stage reads its load at the land door', () => {
  expect(policy.order.indexOf('review')).toBeLessThan(policy.order.indexOf('land'));
  expect(policy.order.indexOf('land')).toBeLessThan(policy.order.indexOf('judge'));
  expect(policy.land_stage?.skip_when_supplied).not.toContain('judge');
  expect(policy.checks.review_held_prs).toMatchObject({ stage: 'review', liaison: '리뷰', cause: 'review-hold' });
  expect(config.owners['리뷰']).toBe('REVIEW-LOOP');
  // one classifier: the doctor names a class the landing audit owns
  expect(loadAuditPolicy().classes.map(c => c.id)).toContain(policy.review_hold!.audit_class);
});

test('S1 · 12-13 15:20 KST replay — land red + greens red + review holding the door → review-hold / REVIEW-LOOP (was greens / judge)', () =>
  scene('replay', async root => {
    ledgers(root, replay.train, replay.ledger);
    const held = reviewHeldPrs(root, now, policy);
    expect(held).toBeGreaterThan(policy.checks.review_held_prs!.max!);
    // the doctor's recorded upstream readings for that tick ⊕ the review load the real observe() now reads from the same ledgers
    const observed = await observe(root, now, config, { idle: async () => null, env: {} });
    expect(observed.metrics.review_held_prs).toBe(held);
    expect(observed.probes?.review_hold).toMatchObject({ ok: true });
    const f = facts({ ...replay.metrics, review_held_prs: observed.metrics.review_held_prs ?? null });
    expect(f.metrics).toMatchObject({ lands_per_hour: 9, greens_per_hour: 0, review_tick_health: 0 });
    expect(replay.said).toBe('greens_per_hour');
    const d = pick(f);
    expect(d.candidates.map(c => [c.stage, c.cause_key, c.owner])).toEqual([['review', 'review-hold', 'REVIEW-LOOP']]);
    expect(d.ignite).toBe(false);
    expect(draft(d.candidates[0], now, policy)?.verify).toBe(`review_held_prs<=${policy.checks.review_held_prs!.max}`);
    // the old order (judge before land) and no review load → the greens verdict the doctor gave all afternoon
    const old = { ...policy, order: ['main', 'supply', 'impl', 'test', 'review', 'judge', 'land', 'resources'] };
    expect(pick(facts(replay.metrics), old).candidates[0]?.cause_key).toBe('greens_per_hour');
    console.log(JSON.stringify({ scenario: 'replay-1213-1520', said: replay.said, review_held_prs: held,
      now: d.candidates.map(c => ({ stage: c.stage, cause: c.cause_key, owner: c.owner })) }));
  }));

test('S1b · land red + greens red, review holds under the line → land (TRAIN-MANAGER), never judge', () => {
  const d = pick(facts({ ...replay.metrics, review_held_prs: 3 }));
  expect(d.candidates[0]?.stage).toBe('land');
  expect(d.candidates[0]?.owner).toBe('TRAIN-MANAGER');
  expect(d.candidates.some(c => c.stage === 'judge')).toBe(false);
});

test('S1c · a refusal share does not hijack a measured review hold or stopped review tick', () => {
  const land = { ok: true, error: null, raw: null, fields: {}, dists: { refusals: { 'pregate-red': 4, 'merge-conflict': 1 } } };
  const held = pick(facts({ ...replay.metrics, review_held_prs: 18, review_tick_health: 0 }, { land }));
  expect(held.candidates.map(c => [c.cause_key, c.owner])).toEqual([['review-hold', 'REVIEW-LOOP']]);
  for (const heldPrs of [2, 18]) {
    const stopped = pick(facts({ ...replay.metrics, review_held_prs: heldPrs, review_tick_health: 25 }, { land }));
    expect(stopped.candidates.map(c => [c.cause_key, c.owner])).toEqual([['review_tick_health', 'REVIEW-LOOP']]);
    expect(stopped.ignite).toBe(false);
  }
});

test('S2 · land at target, greens red → judge is still named (the downstream stage is not lost)', () => {
  const d = pick(facts({ ...replay.metrics, lands_per_hour: 52, train_stall_min: 0, review_held_prs: 2 }));
  expect(d.candidates[0]?.stage).toBe('judge');
  expect(d.candidates[0]?.owner).toBe(config.owners[policy.checks.greens_per_hour!.liaison!]);
});

test('S3 · measurement — distinct review-held PRs in the audit window (train holds ⊕ land-graph refusals) · unmeasured = null', () =>
  scene('measure', root => {
    expect(reviewHeldPrs(root, now, policy)).toBeNull(); // no land ledger → unmeasured, never 0
    const ago = (m: number) => new Date(now - m * 60_000).toISOString();
    ledgers(root, [
      { at: ago(50), event: 'train.hold', pr: 46001, head: 'a1', why: 'review hold (queued): review pending before boarding' },
      { at: ago(20), event: 'train.parked', pr: 46001, head: 'a1', why: 'review hold (queued): review pending before boarding' }, // same PR
      { at: ago(10), event: 'train.hold', pr: 46002, head: 'b1', why: 'review hold (queued): review fail by terra on this head' },
      { at: ago(5), event: 'train.hold', pr: 46003, head: 'c1', why: 'repair-lane: conflict · base x' }, // not review
      { at: ago(90), event: 'train.hold', pr: 46004, head: 'd1', why: 'review hold (queued): review pending' }, // outside the window
    ], [
      { at: ago(15), event: 'decision', action: 'refuse', pr: 46005, head: 'e1', cls: 'review-must-fix', why: 'functional mustFix (2)' },
      { at: ago(15), event: 'decision', action: 'refuse', pr: 46006, head: 'f1', cls: 'review-must-fix', why: 'x', synthetic: true }, // synthetic
    ]);
    expect(reviewHeldPrs(root, now, policy)).toBe(3);
    // either ledger alone is half the reading — unmeasured (null), never a partial count
    for (const missing of ['ledger.jsonl', 'train.jsonl']) {
      const path = join(root, 'land-graph', missing);
      const kept = readFileSync(path, 'utf8');
      rmSync(path);
      expect([missing, reviewHeldPrs(root, now, policy)]).toEqual([missing, null]);
      writeFileSync(path, kept);
    }
    expect(reviewHeldPrs(root, now, { ...policy, review_hold: undefined })).toBeNull();
    expect(() => reviewHeldPrs(root, now, { ...policy, review_hold: { audit_class: 'no-such-class' } })).toThrow(/not an op-landing-audit class/);
  }));

test('r4 MUST 1 · observe restores unresolved pre-boarding holds older than the audit window', () =>
  scene('old-review-parks', async root => {
    const old = new Date(now - WINDOW_MS(loadAuditPolicy()) - MINUTE).toISOString();
    const at = new Date(now).toISOString();
    const parked = Array.from({ length: policy.selection!.review_train_waiting_min + 3 }, (_, pr) => ({
      at: old, event: 'train.parked', pr, head: 'abc',
      why: 'review hold (queued): review pending before boarding',
    }));
    ledgers(root, [...parked,
      { at, event: 'train.unpark', pr: 0 },
      { at, event: 'train.unpark-drop', pr: 1 },
      { at, event: 'train.landed', pr: 2 },
    ], []);
    mkdirSync(join(root, 'loop-agents', 'review-loop'), { recursive: true });
    writeFileSync(join(root, 'loop-agents', 'review-loop', 'last-tick.json'), JSON.stringify({ at }));
    mkdirSync(dirname(stageLedgerPath(root, 'review')), { recursive: true });
    writeFileSync(stageLedgerPath(root, 'review'), '');
    const observed = await observe(root, now, config, {
      idle: async () => null,
      output: { pulls: () => [], git: () => `${'a'.repeat(40)}\tfeat: pr 2 (#2)\n` },
      env: {},
    });
    expect(observed.metrics).toMatchObject({ review_waiting: 0, review_tick_gap_min: 0, review_held_prs: 0,
      review_train_waiting: 4, review_tick_health: 0, lands_per_hour: 1, system_lands_per_hour: 1 });
    expect(pick(observed).candidates[0]?.metric).toBe('lands_per_hour');
  }));

test('r4 MUST 2 · idle and claim source outages retain the ready prescription and disclose missing demand', () =>
  scene('demand-outage', async root => {
    mkdirSync(situationDir(root), { recursive: true });
    writeFileSync(join(situationDir(root), 'situation.json'), JSON.stringify({ at: new Date(now).toISOString(), readyToClaimPerH: 4, awaitingPregate: 8 }));
    const observed = await observe(root, now, config, {
      idle: async () => { throw new Error('idle source unavailable'); }, env: {},
    });
    expect(observed.probes?.idle.ok).toBe(false);
    expect(observed.metrics).toMatchObject({ idle_with_work: null, claim_requests_unanswered: null, ready_binding: null });
    const rx = diagnoseBottleneck(observed, config).prescription;
    expect(rx?.metric).toBe('ready_to_claim_per_hour');
    expect(rx?.cause_reason).toContain('미측정');
    expect(rx?.cause_reason).not.toContain('is not binding');
  }));
