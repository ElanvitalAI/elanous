import { expect, mock, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { casePath } from '../case-ledger/index.js';
import { loadIncidentPolicy } from '../incident/index.js';
import { cycle, doctorHome, verify } from './cycle.js';
import { diagnoseBottleneck } from '../../cli/op-elan-bottleneck-doctor.js';
import { evalSignal, foldTable, frontRed, minutesLine } from '../pipeline-council/index.js';
import { loadCouncil } from '../pipeline-council/node.js';
import { MINUTE, type Facts } from './index.js';
import { ADDRESS, brain, livePorts, liveReceiver, loadDoctor, observe, reviewHealth, writeTcLeverRow } from './live.js';
import { brain as routeBrain } from './live-brain.js';
import { loadDoctor as loadPolicy } from './live-policy.js';
import { ADDRESS as portsAddress, livePorts as portsLivePorts, liveReceiver as portsLiveReceiver, writeTcLeverRow as portsWriteTcLeverRow } from './live-ports.js';

const config = loadDoctor();
// The production budgets live in cos-capacity.yaml. A pending fixture only needs one timer turn.
const fixtureProbeLimit = { timeout_ms: 5, ttl_min: 1 }; // 근거: R-TST36 · test-only timer turn and one-minute cache window

const at = Date.parse('2026-12-14T00:16:00Z');
function diagnose(metrics: Facts['metrics']) {
  return diagnoseBottleneck({
    at, metrics, overloadedHosts: [], throughputAt: null,
    risk: { at: new Date(at).toISOString(), schema: config.risk.schema, phase: 'doctor', sources: {} },
  }, config).prescription;
}

test('A stopped review loop with waiting work outranks the land deficit', () => {
  const health = reviewHealth(1, 11, null, config.policy);
  expect(diagnose({ review_tick_health: health, review_held_prs: 4, greens_per_hour: 0,
    lands_per_hour: 1, train_stall_min: 31, land_queue_depth: 79, green_receipts_per_hour: 4 })?.metric).toBe('review_tick_health');
});

test('16:xxZ: aged test-run backlog outranks ready supply without idle hands', () => {
  const rx = diagnose({ ready_to_claim_per_hour: 4, idle_with_work: 0, claim_requests_unanswered: 0, test_run_oldest_wait: 44,
    test_run_queued: 148, test_run_running: 0, test_run_queued_not_running: 44 });
  expect(rx?.metric).toBe('test_run_oldest_wait');
});

test('Only a gap with demand or a long backoff triggers review recovery', () => {
  expect(reviewHealth(null, null, 600, config.policy)).toBe(1);
  const health = reviewHealth(0, 0.41, 0, config.policy);
  expect(health).toBe(0);
  expect(diagnose({ review_tick_health: health, review_held_prs: 22 })?.metric).toBe('review_held_prs');
  expect(reviewHealth(1, 10, 0, config.policy)).toBe(0);
  expect(reviewHealth(0, 19, 0, config.policy)).toBe(0);
  expect(reviewHealth(null, 19, null, config.policy)).toBeNull();
  expect(reviewHealth(0, 19, 600, config.policy)).toBe(1);
  expect(reviewHealth(0, null, null, config.policy)).toBeNull();
});

test('ready is binding when an idle hand or unanswered work request needs supply', () => {
  const demandCases: Facts['metrics'][] = [{ idle_with_work: 1 }, { claim_requests_unanswered: 1 }];
  for (const need of demandCases) {
    const rx = diagnose({ ready_to_claim_per_hour: 4, lands_per_hour: 1, ...need });
    expect(rx?.cause_key).toBe('ready_to_claim_per_hour');
    expect(rx?.cause_reason).toContain('binding:');
  }
});

test('sustained zero running can bind before the oldest-wait threshold', () => {
  expect(diagnose({ test_run_oldest_wait: 20, test_run_queued: 1, test_run_running: 0, test_run_queued_not_running: 15 })?.metric)
    .toBe('test_run_queued_not_running');
  expect(diagnose({ test_run_oldest_wait: 20, test_run_queued: 1, test_run_running: 0, test_run_queued_not_running: 14 })).toBeNull();
});

test('council treats low ready as informational when the doctor observes no demand', () => {
  const { policy, owners } = loadCouncil();
  const readings = {
    doctor: { ok: true, value: { metrics: { ready_to_claim_per_hour: 4, 'target:lands_per_hour': 50,
      ready_binding: 0, review_tick_health: 0, lands_per_hour: 1 } } },
    job_capacity: { ok: true, value: { last: { at: new Date(at).toISOString(), lanes: [{ lane: 'test-run', queued: 148, oldestAgeMin: 44 }] } } },
  };
  const verdicts = policy.signals.map(signal => evalSignal(signal, readings, at));
  const front = frontRed(foldTable(policy, verdicts, owners));
  expect(front?.red).toEqual(['test_run_oldest_wait']);
});

test('r4 MUST 3 · doctor ignores a stale oldest age carried by an empty test-run queue', () => {
  expect(diagnose({ test_run_queued: 0, test_run_running: 0, test_run_oldest_wait: 44,
    test_run_queued_not_running: 0 })).toBeNull();
});

test('a leftover dispatch streak cannot prescribe with an empty or unmeasured queue', () => {
  for (const queued of [0, null]) {
    expect(diagnose({ test_run_queued: queued, test_run_running: 0, test_run_oldest_wait: 44,
      test_run_queued_not_running: 21 })).toBeNull();
  }
});

test('council cannot prescribe from an expired capacity snapshot', () => {
  const { policy } = loadCouncil();
  const signal = policy.signals.find(signal => signal.id === 'test_run_oldest_wait')!;
  const expired = new Date(at - (config.policy.max_fact_age_min + 1) * MINUTE).toISOString();
  const verdict = evalSignal(signal, { job_capacity: { ok: true, value: { last: {
    at: expired, lanes: [{ lane: 'test-run', queued: 148, running: 0, oldestAgeMin: 44 }],
  } } } }, at);
  expect(verdict.red).toBeNull();
  expect(verdict.values).toEqual([null, null]);
});

test('unmeasured queue postpones verification without succession', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-unmeasured-'));
  try {
    const events: string[] = [];
    const ports = { prescribe() {}, settle() { events.push('settle'); }, notice() {}, succeed() { events.push('succeed'); } };
    const initial: Facts = { at, throughputAt: null, overloadedHosts: [], risk: { at: new Date(at).toISOString(), schema: config.risk.schema, phase: 'doctor', sources: {} },
      metrics: { test_run_queued: 148, test_run_running: 0, test_run_oldest_wait: 44, test_run_queued_not_running: 0 } };
    const rx = diagnose(initial.metrics)!;
    cycle(root, initial, rx, rx, config.policy, ports);
    events.length = 0;
    verify(root, { ...initial, at: at + (config.policy.due_min + config.policy.remeasure_min + 1) * MINUTE,
      metrics: { ...initial.metrics, test_run_queued: null } }, config.policy, ports);
    const state = JSON.parse(readFileSync(join(doctorHome(root), 'state.json'), 'utf8'));
    expect(state.episodes[0].failures).toBe(0);
    expect(events).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('other prescriptions disclose missing test-run conditions', () => {
  for (const missing of ['test_run_oldest_wait', 'test_run_running'] as const) {
    const rx = diagnose({ review_tick_health: 58, test_run_queued: 3, test_run_oldest_wait: 44, test_run_running: 0,
      test_run_queued_not_running: 20, [missing]: null });
    expect(rx?.cause_reason).toContain('미측정');
  }
});

test('expired test-run capacity remains visible alongside a green signal', () => {
  const { policy, owners } = loadCouncil();
  const readings = { doctor: { ok: true, value: { metrics: { greens_per_hour: 12, 'target:greens_per_hour': 10 } } },
    job_capacity: { ok: true, value: { last: { at: new Date(at - (config.policy.max_fact_age_min + 1) * MINUTE).toISOString(),
      lanes: [{ lane: 'test-run', queued: 148, running: 0, oldestAgeMin: 44 }] } } } };
  const verdicts = policy.signals.map(signal => evalSignal(signal, readings, at));
  const signal = verdicts.find(v => v.id === 'test_run_oldest_wait')!;
  const stage = foldTable(policy, verdicts, owners).find(row => row.id === signal.stage)!;
  expect(stage.unmeasured).toContain(signal.id);
  expect(stage.state).not.toBe('green');
  expect(minutesLine([stage])).toContain(signal.id);
});

test('a steady pregate desk leaves the larger review hold as the front red', () => {
  const rx = diagnose({ pregate_waiting: 6, pregate_desk_steady: 1, pregate_desk_room: 1, pregate_desk_need: -5,
    review_held_prs: 20, lands_per_hour: 9, lands_per_hour_recent_baseline: 11 });
  expect(rx?.cause_key).toBe('review-hold');
  expect(rx?.cause_reason).toContain('pregate 는 desk steady · 영향 작음');
});

test('a lone red with 26 waiting and a steady desk is recorded as non-binding', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-non-binding-'));
  try {
    const facts: Facts = { at, metrics: { pregate_waiting: 26, pregate_desk_steady: 1, pregate_desk_room: 1,
      greens_per_hour: 100, lands_per_hour: 100 }, overloadedHosts: [], throughputAt: null,
      risk: { at: new Date(at).toISOString(), schema: config.risk.schema, phase: 'doctor', sources: {} } };
    const deliver = mock(() => {});
    const ports = { prescribe: deliver, settle() {}, notice() {} };
    const tick = (waiting: number, minute: number) => {
      const observed = { ...facts, at: at + minute * MINUTE, metrics: { ...facts.metrics, pregate_waiting: waiting } };
      const { selection, prescription } = diagnoseBottleneck(observed, config);
      return cycle(root, observed, selection.candidates[0], prescription, config.policy, ports, selection.nonBinding);
    };
    tick(26, 0);
    const row = JSON.parse(readFileSync(join(doctorHome(root), 'observations.jsonl'), 'utf8'));
    expect(row.outcome).toBe('non-binding');
    expect(row).toMatchObject({ cause: 'pregate_waiting', cause_reason: expect.stringContaining('desk steady'),
      metrics: { pregate_waiting: 26 } });
    expect(tick(26, 1).outcome).toBe('non-binding');
    expect(tick(25, 2).outcome).toBe('clear');
    expect(tick(25, 3).outcome).toBe('non-binding');
    expect(tick(0, 4).outcome).toBe('clear');
    expect(deliver).not.toHaveBeenCalled();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a delivered prescription appears in the observation with its owner and deadline', () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-rx-'));
  try {
    const prescription = diagnose({ review_held_prs: 20 })!;
    const facts: Facts = { at, metrics: { review_held_prs: 20 }, overloadedHosts: [], throughputAt: null,
      risk: { at: new Date(at).toISOString(), schema: config.risk.schema, phase: 'doctor', sources: {} } };
    const deliver = mock(() => {});
    cycle(root, facts, prescription, prescription, config.policy, { prescribe: deliver, settle() {}, notice() {} });
    const row = JSON.parse(readFileSync(join(doctorHome(root), 'observations.jsonl'), 'utf8'));
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(row.outcome).toBe('prescribed');
    expect(row.rx).toMatchObject({ action: prescription.action, owner: prescription.owner,
      deadline_at: prescription.due_at, signal: 'review_held_prs' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a timed-out idle probe leaves other readings available', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-probe-'));
  try {
    const bounded = { ...config, policy: { ...config.policy,
      probe_limits: { idle: fixtureProbeLimit } } };
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const facts = await observe(root, at, bounded, {
      idle: async () => { await blocked; return { idleWithWork: [], stalledHolders: [] }; },
      jobKindZeroSuccess: async () => [],

      env: { ...process.env, LAND_TRAIN_QUEUE: '' },
    });
    release();
    expect(facts.metrics.idle_with_work).toBeNull();
    expect(facts.probes?.idle?.ok).toBe(false);
    expect(facts.probes?.pregate_desk?.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a partial idle observation is visible and not cached as complete', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-idle-partial-'));
  try {
    const bounded = { ...config, policy: { ...config.policy, probe_limits: { idle: config.policy.probe_limits?.idle ?? fixtureProbeLimit } } };
    const idle = mock(async () => ({ idleWithWork: [{ seat: 'READY', sinceMs: 1 }],
      stalledHolders: [{ seat: 'BUSY', sinceMs: 2 }], unmeasuredSeats: ['FAILED'] }));
    const io = { idle, jobKindZeroSuccess: async () => [], env: { ...process.env, LAND_TRAIN_QUEUE: '' } };
    const first = await observe(root, at, bounded, io);
    expect(first.metrics).toMatchObject({ idle_with_work: 1, stalled_hands: 1 });
    expect(first.probes?.idle).toMatchObject({ ok: false, error: 'partial idle observation: FAILED' });
    await observe(root, at + 1, bounded, io);
    expect(idle).toHaveBeenCalledTimes(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('observe bounds the real job-kind child when the incident ledger blocks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-probe-child-'));
  try {
    const incident = loadIncidentPolicy().policy!;
    const path = casePath(root, incident.domain);
    // A FIFO with no writer blocks the synchronous backup read inside the child process.
    const blocked = path + incident.ledgerBackupSuffixes![0];
    mkdirSync(dirname(blocked), { recursive: true });
    execFileSync('mkfifo', [blocked]);
    const limit = { ...fixtureProbeLimit, timeout_ms: 1000 }; // 근거: R-TST36 · allow the local child to start before testing its deadline
    const bounded = { ...config, policy: { ...config.policy, probe_limits: { job_kind_zero_success: limit } } };
    const io = { idle: async () => ({ idleWithWork: [], stalledHolders: [] }), env: { ...process.env, LAND_TRAIN_QUEUE: '' } };
    const facts = await observe(root, at, bounded, io);
    expect(facts.metrics).toMatchObject({ job_kind_zero_success: null, idle_with_work: 0 });
    expect(facts.probes?.job_kind_zero_success).toMatchObject({ ok: false, error: 'Error: timed out after 1000 ms' });
    // the timed-out child is gone, not left waiting on the FIFO
    const left = () => execFileSync('ps', ['-axww', '-o', 'command=']).toString().split('\n').filter(line => line.includes(root));
    for (let i = 0; i < 40 && left().length; i++) await Bun.sleep(50);
    expect(left()).toEqual([]);
    rmSync(blocked);
    const recovered = await observe(root, at + MINUTE, config, io);
    expect(recovered.metrics.job_kind_zero_success).toBe(0);
    expect(recovered.probes?.job_kind_zero_success?.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('stock impact overtakes stage order and a falling landing rate breaks a close stock comparison', () => {
  expect(diagnose({ pregate_waiting: 6, review_held_prs: 20 })?.cause_key).toBe('review-hold');
  expect(diagnose({ pregate_waiting: 21, review_held_prs: 20, lands_per_hour: 9,
    lands_per_hour_recent_baseline: 9 })?.cause_key).toBe('pregate_waiting');
  expect(diagnose({ pregate_waiting: 21, review_held_prs: 20, lands_per_hour: 9,
    lands_per_hour_recent_baseline: 12 })?.cause_key).toBe('review-hold');
});

test('the council applies the same review versus pregate impact and spare-room exclusion', () => {
  const { policy, owners } = loadCouncil();
  for (const [pregate_desk_steady, pregate_waiting] of [[1, 26], [0, 6], [0, 26]]) {
    const readings = { doctor: { ok: true, value: { at: new Date(at).toISOString(), metrics: {
      pregate_waiting, pregate_desk_steady, pregate_desk_room: 1, review_held_prs: 20,
      lands_per_hour: 9, lands_per_hour_recent_baseline: 11,
    } } } };
    const verdicts = policy.signals.map(signal => evalSignal(signal, readings, at));
    expect(frontRed(foldTable(policy, verdicts, owners))?.red)
      .toEqual([pregate_desk_steady === 0 && pregate_waiting === 26 ? 'pregate_waiting' : 'review_held_prs']);
  }
});

test('slow probes reuse successful results until TTL and retry expired entries independently', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-cache-'));
  try {
    const bounded = { ...config, policy: { ...config.policy, probe_limits: {
      idle: fixtureProbeLimit, job_kind_zero_success: fixtureProbeLimit,
    } } };
    const idle = mock(async () => ({ idleWithWork: [], stalledHolders: [] }));
    const jobKindZeroSuccess = mock(async () => []);
    const io = { idle, jobKindZeroSuccess, env: { ...process.env, LAND_TRAIN_QUEUE: '' } };
    const first = await observe(root, at, bounded, io);
    expect(first.metrics).toMatchObject({ idle_with_work: 0, job_kind_zero_success: 0 });
    const cached = await observe(root, at + MINUTE, bounded, io);
    expect(cached.probes?.idle).toMatchObject({ ok: true, cached_at: '2026-12-14T00:16:00.000Z' });
    expect(cached.probes?.job_kind_zero_success).toMatchObject({ ok: true, cached_at: '2026-12-14T00:16:00.000Z' });
    expect(idle).toHaveBeenCalledTimes(1);
    expect(jobKindZeroSuccess).toHaveBeenCalledTimes(1);
    const expired = await observe(root, at + MINUTE + 1, bounded, { ...io,
      jobKindZeroSuccess: () => new Promise(() => {}),
    });
    expect(idle).toHaveBeenCalledTimes(2);
    expect(expired.metrics).toMatchObject({ idle_with_work: 0, job_kind_zero_success: null });
    expect(expired.probes?.job_kind_zero_success).toMatchObject({ ok: false, error: 'Error: timed out after 5 ms' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.each([[100, 'pregate_waiting'], [41, 'pregate_waiting'], [40, 'review_tick_health']] as const)(
  'doctor resolves direct review versus binding pregate with %i waiting',
  (pregate_waiting, expected) => {
    expect(diagnose({ review_tick_health: 1, review_held_prs: 20, pregate_waiting,
      pregate_desk_steady: 0, pregate_desk_room: 0 })?.metric).toBe(expected);
  },
);

test.each([[100, 'pregate_waiting'], [41, 'pregate_waiting'], [40, 'review_tick_health']] as const)(
  'council resolves direct review versus binding pregate with %i waiting',
  (pregate_waiting, expected) => {
    const { policy, owners } = loadCouncil();
    const readings = { doctor: { ok: true, value: { metrics: {
      review_tick_health: 1, review_held_prs: 20, pregate_waiting, pregate_desk_steady: 0, pregate_desk_room: 0,
    } } } };
    const verdicts = policy.signals.map(signal => evalSignal(signal, readings, at));
    expect(frontRed(foldTable(policy, verdicts, owners))?.red).toEqual([expected]);
  },
);

test.each([0, null])('a stopped review loop takes priority with review stocks of %s', (reviewStock) => {
  const metrics = {
    review_tick_health: 1, review_held_prs: reviewStock, review_train_waiting: reviewStock,
    pregate_waiting: 4, pregate_desk_steady: 0, pregate_desk_room: 0,
  };
  expect(diagnose(metrics)?.metric).toBe('review_tick_health');
});

test.each([0, null])('the council preserves a review impact score of %s and prioritizes the stopped loop', (reviewStock) => {
  const { policy, owners } = loadCouncil();
  const readings = { doctor: { ok: true, value: { metrics: {
    review_tick_health: 1, review_held_prs: reviewStock, review_train_waiting: reviewStock,
    pregate_waiting: 4, pregate_desk_steady: 0, pregate_desk_room: 0,
  } } } };
  const verdicts = policy.signals.map(signal => evalSignal(signal, readings, at));
  expect(frontRed(foldTable(policy, verdicts, owners))?.red).toEqual(['review_tick_health']);
  expect(verdicts.find(verdict => verdict.id === 'review_tick_health')?.landingImpact?.score).toBe(reviewStock);
});

test('BOTTLENECK-DOCTOR-PROBE-FAIL-CACHE: a failed slow probe with fail_ttl_min is not retried inside that window · retried after it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-fail-cache-'));
  try {
    const bounded = { ...config, policy: { ...config.policy, probe_limits: { idle: { ...fixtureProbeLimit, fail_ttl_min: 2 } } } };
    const idle = mock(() => new Promise<null>(() => {}));
    const io = { idle, jobKindZeroSuccess: async () => [], env: { ...process.env, LAND_TRAIN_QUEUE: '' } };
    const first = await observe(root, at, bounded, io);
    expect(first.probes?.idle).toMatchObject({ ok: false, error: 'Error: timed out after 5 ms' });
    const cached = await observe(root, at + MINUTE, bounded, io);
    expect(cached.probes?.idle).toMatchObject({ ok: false, cached_at: '2026-12-14T00:16:00.000Z' });
    expect(cached.metrics.idle_with_work).toBeNull();
    expect(idle).toHaveBeenCalledTimes(1);
    await observe(root, at + 2 * MINUTE + 1, bounded, io);
    expect(idle).toHaveBeenCalledTimes(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Structural regression: policy loading and brain routing must not drift back into the live adapter.
test('live entrypoint delegates policy and brain responsibilities to separate modules', () => {
  expect(loadDoctor).toBe(loadPolicy);
  expect(brain).toBe(routeBrain);
  expect(reviewHealth(null, null, 599, config.policy)).toBe(0);
});

test('stale land refusal episodes follow their own counts, including missing evidence', async () => {
  const root = mkdtempSync(join(tmpdir(), 'doctor-refusal-'));
  try {
    const events: string[] = [];
    const ports = { prescribe() {}, settle(row: { cause_key: string }) { events.push(row.cause_key); }, notice() {} };
    const initial = await observe(root, at, config, { idle: async () => null, jobKindZeroSuccess: async () => [], env: {} });
    const rx = diagnose({ lands_per_hour: 1 })!;
    const cause_key = 'land-ratchet';
    cycle(root, initial, rx, { ...rx, cause_key }, config.policy, ports);
    const now = at + 2047 * MINUTE; // board replay
    const measure = async (lands: number) => {
      const facts = await observe(root, now, config, { idle: async () => null, jobKindZeroSuccess: async () => [], env: {} });
      facts.metrics.lands_per_hour = lands;
      verify(root, facts, config.policy, ports);
    };
    await measure(config.targets.landsPerHour);
    expect(events).toEqual([]);
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), JSON.stringify({ event: 'refused', cls: 'merge-conflict', at: new Date(now).toISOString() }));
    await measure(1);
    expect(events).toEqual([cause_key]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('HOT-FILE-SPLIT-LIVE-176200: live-ports.ts is split from live.ts with re-exports and no back-edge', () => {
  expect(ADDRESS).toBe(portsAddress);
  expect(livePorts).toBe(portsLivePorts);
  expect(liveReceiver).toBe(portsLiveReceiver);
  expect(writeTcLeverRow).toBe(portsWriteTcLeverRow);
  const portsSource = readFileSync(join(import.meta.dir, 'live-ports.ts'), 'utf8');
  expect(portsSource).not.toMatch(/from\s+['"]\.\/live\.(?:js|ts)['"]/);
});
