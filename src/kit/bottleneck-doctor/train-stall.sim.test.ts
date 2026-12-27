// BOTTLENECK-DOCTOR-TRAIN-STALL-INPUT — 12-10 20:18~23:02 KST the train landed 0 for 2 h+ (queue 42~54 · GREEN intake ~25/h · lands
// 4~5/h · no landing train in the hour) while the doctor said cause=ready_to_claim_per_hour (supply) five ticks in a row: it saw no land-stage fact and
// the order put supply (ready 14/h < 50) before land. Scenes: the night replay → train-stall / TRAIN-MANAGER (P0) · supply short →
// the supply verdict unchanged · normal → nothing · an empty queue with an old landed row is not a stall.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { decide, draft, upstreamSupplied, type Facts } from './index.js';
import { cycle, verify } from './cycle.js';
import { boardableQueue, landQueueOf, landStageFacts, livePorts, loadDoctor, observe } from './live.js';
import { stageSlotsSnapshotPath } from '../stage-slots/live.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { msgStoreOf } from '../coord-homeostasis/live.js';

const config = loadDoctor();
const { policy } = config;
const now = Date.parse('2026-12-10T14:02:00Z'); // 23:02 KST
const ago = (m: number) => new Date(now - m * 60_000).toISOString();

/** a synthetic train ledger: `landedAgo` = minutes since the last train.landed · `intakePerHour` distinct PRs with green-intake in the last hour */
function ledger(root: string, landedAgo: number, intakePerHour: number, landedEvery = 0) {
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const rows: Record<string, unknown>[] = [{ at: ago(240), event: 'train.supervise' }];
  for (let i = 0; i < intakePerHour; i++) rows.push({ at: ago(55 - (i * 50) / Math.max(1, intakePerHour)), event: 'train.green-intake', pr: 45000 + i, head: 'h' });
  rows.push({ at: ago(landedAgo + 1), event: 'train.check', run: 'r1', train: 1, cars: [44001, 44002], verdict: 'green' });
  rows.push({ at: ago(landedAgo), event: 'train.landed', run: 'r1', train: 1, pr: 44001 }, { at: ago(landedAgo), event: 'train.landed', run: 'r1', train: 1, pr: 44002 });
  if (landedEvery) for (let m = landedAgo - landedEvery; m > 0; m -= landedEvery) rows.push({ at: ago(m), event: 'train.landed', run: 'r2', train: 2, pr: 46000 + m });
  rows.sort((a, b) => Date.parse(String(a.at)) - Date.parse(String(b.at)));
  writeFileSync(join(root, 'land-graph', 'train.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
}

function facts(root: string, queue: number | null, metrics: Facts['metrics']): Facts {
  return { at: now, throughputAt: new Date(now).toISOString(), overloadedHosts: [],
    risk: { at: new Date(now).toISOString(), schema: 'risk-phase@1', phase: 'train-stall', sources: {} },
    metrics: { idle_with_work: 0, stalled_hands: 0, pregate_waiting: 0, main_red_not_car: 0, review_tick_health: 0, judge_queue_median_wait: null,
      host_load_per_cpu: 0.7, 'target:greens_per_hour': 10, 'target:lands_per_hour': 50, ...metrics,
      ...landStageFacts(root, now, policy, queue, typeof metrics.lands_per_hour === 'number' ? metrics.lands_per_hour : null) } };
}

function scene<T>(name: string, run: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), `doctor-${name}-`));
  try { return run(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('policy: the land stage block and the train-stall check are declared in cos-capacity.yaml (no literal in code)', () => {
  expect(policy.land_stage?.stage).toBe('land');
  expect(policy.land_stage?.skip_when_supplied).toContain('supply');
  expect(policy.checks.train_stall_min).toMatchObject({ stage: 'land', cause: 'train-stall', preempt: true, liaison: '착지' });
  expect(config.owners['착지']).toBe('TRAIN-MANAGER');
});

test('E1 · 12-10 night replay — supply ample, train stalled 140 min with 48 cars queued → train-stall / TRAIN-MANAGER (P0)', () => scene('night', root => {
  ledger(root, 140, 25);
  const f = facts(root, 48, { ready_to_claim_per_hour: 14, greens_per_hour: 2, lands_per_hour: 4 });
  expect(f.metrics).toMatchObject({ train_since_landed_min: 140, train_stall_min: 140, land_queue_depth: 48, green_receipts_per_hour: 25, cars_per_landing_train: null, land_per_green_ratio: 0.16 });
  expect(upstreamSupplied(f, policy, config.targets)).toBe(true);
  const d = decide(f, policy, config.risk, config.targets, config.owners);
  expect(d.candidates.map(c => [c.stage, c.cause_key, c.owner])).toEqual([['land', 'train-stall', 'TRAIN-MANAGER']]);
  expect(d.ignite).toBe(false);
  const rx = draft(d.candidates[0], now, policy);
  expect(rx?.verify).toBe(`train_stall_min<=${policy.checks.train_stall_min!.max}`);
  // the real cycle + live ports: one prescription mail to a live TRAIN-MANAGER (fresh supervision tick) at ledger p0
  const tick = join(root, 'loop-agents', policy.receivers!['TRAIN-MANAGER']!.tick);
  mkdirSync(dirname(tick), { recursive: true });
  writeFileSync(tick, '{}');
  utimesSync(tick, new Date(now), new Date(now));
  const report = cycle(root, f, d.candidates[0], rx, policy, livePorts(root, now));
  expect(report.outcome).toBe('prescribed');
  const store = openMsgStore(msgStoreOf(root));
  try {
    const mails = store.db.query("SELECT recipient AS t, priority AS p, body FROM msg_messages WHERE body LIKE '%train-stall%'").all() as { t: string; p: number; body: string }[];
    expect(mails.map(m => [m.t, m.p])).toEqual([["TRAIN-MANAGER", policy.checks.train_stall_min!.mail_priority!]]);
  } finally { store.close(); }
  // the due passes with the train still stalled → the stand-in gets the succession mail at the same p0
  const later = Date.parse(rx!.due_at) + 60_000;
  verify(root, { ...f, at: later }, policy, livePorts(root, later));
  const again = openMsgStore(msgStoreOf(root));
  try {
    const succession = again.db.query("SELECT recipient AS t, priority AS p FROM msg_messages WHERE body LIKE '[succession%'").all() as { t: string; p: number }[];
    expect(succession).toEqual([{ t: policy.stand_in!, p: policy.checks.train_stall_min!.mail_priority! }]);
  } finally { again.close(); }
}));

test('E1b · supply ample, land slow but the train still lands → the land stage (not supply) is named', () => scene('slow', root => {
  ledger(root, 30, 25, 15);
  const f = facts(root, 30, { ready_to_claim_per_hour: 14, greens_per_hour: 12, lands_per_hour: 8 });
  expect(f.metrics.train_stall_min).toBeLessThanOrEqual(policy.checks.train_stall_min!.max!);
  expect(f.metrics.cars_per_landing_train).toBe(2); // the in-window green check landed both its cars (trainBundleKpi)
  const d = decide(f, policy, config.risk, config.targets, config.owners);
  expect(d.candidates[0]?.stage).toBe('land');
  expect(d.candidates[0]?.owner).toBe('TRAIN-MANAGER');
}));

test('E2 · supply short — few GREEN arrivals, empty queue → the supply verdict is unchanged', () => scene('short', root => {
  ledger(root, 150, 3);
  const f = facts(root, 0, { ready_to_claim_per_hour: 14, idle_with_work: 1, greens_per_hour: 12, lands_per_hour: 3 });
  expect(f.metrics.train_since_landed_min).toBe(150);
  expect(f.metrics.train_stall_min).toBe(0); // E4: nothing waits → not a stall
  expect(upstreamSupplied(f, policy, config.targets)).toBe(false);
  const d = decide(f, policy, config.risk, config.targets, config.owners);
  expect(d.candidates.map(c => [c.stage, c.cause_key])).toEqual([['supply', 'ready_to_claim_per_hour']]);
}));

test('E3 · normal — lands at target, train landing → no candidate', () => scene('normal', root => {
  ledger(root, 50, 55, 2);
  const f = facts(root, 6, { ready_to_claim_per_hour: 60, greens_per_hour: 12, lands_per_hour: 52 });
  const d = decide(f, policy, config.risk, config.targets, config.owners);
  expect(d.candidates).toEqual([]);
}));

test('main red still outranks a train stall', () => scene('main', root => {
  ledger(root, 140, 25);
  const f = facts(root, 48, { ready_to_claim_per_hour: 14, greens_per_hour: 2, lands_per_hour: 4, main_red_not_car: 4 });
  expect(decide(f, policy, config.risk, config.targets, config.owners).candidates[0]?.stage).toBe('main');
}));

test('unmeasured — no train ledger or no queue reading → null (an observation defect, never a stall)', () => scene('none', root => {
  expect(landStageFacts(root, now, policy, 10, 4).train_stall_min).toBeNull();
  ledger(root, 140, 25);
  expect(landStageFacts(root, now, policy, null, 4).train_stall_min).toBeNull();
}));

test('C1 · the real observe() reads the land stage from stage-slots.json + train.jsonl under the state root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-observe-'));
  try {
    ledger(root, 140, 25);
    const snapshot = stageSlotsSnapshotPath(root);
    mkdirSync(dirname(snapshot), { recursive: true });
    writeFileSync(snapshot, JSON.stringify({ at: new Date(now).toISOString(), stages: { land: { queueDepth: 48, cap: 35 } } }));
    // env {} = the queue file under this root (absent → the stage-slots snapshot), never a host's LAND_TRAIN_QUEUE
    const f = await observe(root, now, config, { idle: async () => null, env: {} });
    expect(f.metrics).toMatchObject({ train_since_landed_min: 140, train_stall_min: 140, land_queue_depth: 48, green_receipts_per_hour: 25, cars_per_landing_train: null });
    // the throughput row is absent in this root (lands null) → the stall alone names the land stage
    const d = decide({ ...f, metrics: { ...f.metrics, ready_to_claim_per_hour: 14 } }, policy, config.risk, config.targets, config.owners);
    expect(d.candidates.map(c => [c.stage, c.cause_key, c.owner])).toEqual([['land', 'train-stall', 'TRAIN-MANAGER']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('E1r · real replay 12-10 20:00~23:10 KST — the recorded HQ ledgers through the real observe() → decide(), tick by tick', async () => {
  const night = JSON.parse(readFileSync(join(import.meta.dir, 'night-1210.fixture.json'), 'utf8')) as {
    train: Record<string, unknown>[]; landWaiting: [string, number][]; ticks: { at: string; said: string; metrics: Facts['metrics'] }[];
  };
  const root = mkdtempSync(join(tmpdir(), 'doctor-replay-'));
  try {
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), night.train.map(r => JSON.stringify(r)).join('\n') + '\n');
    const snapshot = stageSlotsSnapshotPath(root);
    mkdirSync(dirname(snapshot), { recursive: true });
    const landKeys = ['train_stall_min', 'land_queue_depth', 'cars_per_landing_train', 'green_receipts_per_hour', 'land_per_green_ratio'] as const;
    const rows = [];
    for (const tick of night.ticks) {
      const at = Date.parse(tick.at);
      const queue = night.landWaiting.filter(([when]) => Date.parse(when) <= at).at(-1)?.[1] ?? 0;
      // the train queue file holds the sensed cars · the stage-slots snapshot reads 0 (the flapping land-tick value) — observe must use the file
      writeFileSync(join(root, 'land-graph', 'train', 'hq-lane.queue'), Array.from({ length: queue }, (_, i) => `${44000 + i}|p1 head=${'a'.repeat(12)}\n`).join(''));
      writeFileSync(snapshot, JSON.stringify({ at: tick.at, stages: { land: { queueDepth: 0 } } }));
      const observed = await observe(root, at, config, { idle: async () => null, jobKindZeroSuccess: async () => [], env: {} });
      // upstream readings (throughput · situation · judge) are the doctor's own recorded metrics for that tick; the land stage is observed
      const metrics = { ...tick.metrics, ...Object.fromEntries(landKeys.map(key => [key, observed.metrics[key] ?? null])) };
      const d = decide({ ...observed, metrics }, policy, config.risk, config.targets, config.owners);
      rows.push({ at: tick.at, said: tick.said, stall: metrics.train_stall_min, queue: metrics.land_queue_depth, now: d.candidates[0]?.cause_key, owner: d.candidates[0]?.owner });
    }
    // the old doctor said supply on every recorded tick
    expect(new Set(rows.map(r => r.said))).toEqual(new Set(['ready_to_claim_per_hour']));
    // the land queue came from the file, not the 0 snapshot
    expect(rows.every(r => r.queue === (night.landWaiting.filter(([when]) => Date.parse(when) <= Date.parse(r.at)).at(-1)?.[1] ?? 0))).toBe(true);
    // the rule: past the stall line with cars waiting → train-stall / TRAIN-MANAGER · under it → not train-stall
    const line = policy.checks.train_stall_min!.max!;
    for (const r of rows) {
      if (r.stall !== null && r.stall! > line) expect([r.at, r.now, r.owner]).toEqual([r.at, 'train-stall', 'TRAIN-MANAGER']);
      else expect([r.at, r.now]).not.toEqual([r.at, 'train-stall']);
    }
    const first = rows.findIndex(r => r.now === 'train-stall');
    // last landed 11:18:18Z (20:18 KST) → the first tick past 40 min is 12:00Z (21:00 KST) and every later tick keeps naming it (no flapping)
    expect(rows[first]?.at.slice(0, 16)).toBe('2026-12-10T12:00');
    expect(rows.slice(first).every(r => r.now === 'train-stall')).toBe(true);
    expect(rows.length - first).toBe(26);
    console.log(JSON.stringify({ scenario: 'recorded-replay-first-five-stalled-ticks', ticks: rows.slice(first, first + 5) }));
    // before the stall line, with GREEN intake ≥ 0.4 × target, the land stage (TRAIN-MANAGER) — not supply — while lands are measured
    expect(rows.slice(0, first).filter(r => r.now === 'lands_per_hour').length).toBeGreaterThan(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an unreadable train queue file is unmeasured (null) — never the snapshot fallback', () => scene('unreadable', root => {
  mkdirSync(join(root, 'land-graph', 'train', 'hq-lane.queue'), { recursive: true }); // a directory → EISDIR, not ENOENT
  expect(() => boardableQueue(root, {})).toThrow();
  expect(landQueueOf(root, 30, {})).toBeNull();
  rmSync(join(root, 'land-graph', 'train', 'hq-lane.queue'), { recursive: true });
  expect(landQueueOf(root, 30, {})).toBe(30); // no file → the snapshot
}));

test('the boardable queue = the train queue file minus repair-lane parked lines (null without the file)', () => scene('queue', root => {
  expect(boardableQueue(root, {})).toBeNull();
  mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'train', 'hq-lane.queue'), [
    '45159|p0 head=0574c39f0fe7 receipt=45159-0574c39f0fe7-msb1',
    '45087|p1 head=0f824b229b9d receipt=45087-0f824b229b9d-minim5',
    '43863|p1 green-intake head=4d6908365758 · parked: repair-lane needs-rebuild: 3 repair attempts failed head=4d69083657580549ce643f8d290dee30c1aef7c9',
  ].join('\n') + '\n');
  expect(boardableQueue(root, {})).toBe(2);
}));

test('the boardable queue excludes PRs parked in train.jsonl unless the queue line carries a newer head', () => scene('queue-parked', root => {
  mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
  writeFileSync(join(root, 'land-graph', 'train', 'hq-lane.queue'), [
    '45159|p0 head=0574c39f0fe7 receipt=45159-0574c39f0fe7-msb1',
    '45087|p1 head=0f824b229b9d receipt=45087-0f824b229b9d-minim5',
    '45088|p1 head=bbbbbbbbbbbb receipt=45088-bbbbbbbbbbbb-r2',
  ].join('\n') + '\n');
  writeFileSync(join(root, 'land-graph', 'train.jsonl'), [
    JSON.stringify({ at: '2026-12-25T02:00:00Z', event: 'train.parked', pr: 45087, head: '0f824b229b9d'.padEnd(40, '0'), why: 'review hold (queued): review fail by gpt-6.1-terra' }),
    JSON.stringify({ at: '2026-12-25T02:00:00Z', event: 'train.parked', pr: 45088, head: 'aaaaaaaaaaaa'.padEnd(40, '0'), why: 'review hold (queued): review fail by gpt-6.1-terra' }),
  ].join('\n') + '\n');
  expect(boardableQueue(root, {})).toBe(2);
}));


test('failure and empty queue inputs retain honest observations and tick verdicts', async () => {
  for (const mode of ['unreadable', 'empty'] as const) {
    const root = mkdtempSync(join(tmpdir(), `doctor-input-${mode}-`));
    try {
      ledger(root, 140, 3);
      const queue = join(root, 'land-graph', 'train', 'hq-lane.queue');
      mkdirSync(dirname(queue), { recursive: true });
      if (mode === 'unreadable') mkdirSync(queue); // EISDIR: a real source read failure
      else writeFileSync(queue, '');
      const observed = await observe(root, now, config, { idle: async () => null, env: {} });
      const metrics: Facts['metrics'] = { ...observed.metrics, idle_with_work: 1, stalled_hands: 0, pregate_waiting: 0,
        main_red_not_car: 0, review_tick_health: 0, ready_to_claim_per_hour: 14, greens_per_hour: 12, lands_per_hour: 3 };
      const d = decide({ ...observed, metrics }, policy, config.risk, config.targets, config.owners);
      expect(metrics.land_queue_depth).toBe(mode === 'empty' ? 0 : null);
      expect(metrics.train_stall_min).toBe(mode === 'empty' ? 0 : null);
      expect(d.candidates.map(c => [c.stage, c.cause_key])).toEqual([['supply', 'ready_to_claim_per_hour']]);
      console.log(JSON.stringify({ scenario: mode, queue: metrics.land_queue_depth, stall: metrics.train_stall_min,
        verdict: d.candidates.map(c => ({ stage: c.stage, cause: c.cause_key, owner: c.owner })) }));
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
