// LAND-CHECKS-REMOTE-BY-CAPACITY — host ranking by the guardian's capacity facts. Literal expectations (OPS-RULES 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds, submit } from '../kit/gate-desk/index.js';
import { rehomeDesk } from './land-desk.js';
import { capacityOrder, formatRanking, loadCapacityPolicy, parseCapacityPolicy, rankHostsByCapacity } from './land-check-hosts.js';
import { hostUnavailable, rehomeOne, strandedReceipts } from './receipt-rehome.js';

// 출처: #42361 — graphs/policies/land-checks-remote.yaml capacity (literal copy, independent of the product file)
const POL = { minFreeCores: 4, maxLoadPerCpu: 0.85, maxFactAgeMin: 15 };
const NOW = Date.parse('2026-12-04T00:30:00Z');
const fresh = '2026-12-04T00:25:00Z';
const stale = '2026-12-03T22:00:00Z';

describe('rankHostsByCapacity', () => {
  test('12-03 world: busy mbp no longer first · idle gcp4 first · HQ never', () => {
    const r = rankHostsByCapacity([
      { host: 'mbp', ncpu: 12, load1: 30, loadAt: fresh, health: 'healthy' },
      { host: 'minih', ncpu: 8, load1: 1, loadAt: stale, health: 'healthy' },
      { host: 'aws1', ncpu: 16, load1: 6, loadAt: fresh, health: 'healthy' },
      { host: 'gcp4', ncpu: 32, load1: 2, loadAt: fresh, health: 'healthy' },
      { host: 'gcp1', ncpu: 16, load1: 1, loadAt: fresh, health: 'healthy', hq: true },
    ], POL, NOW);
    expect(r.ordered).toEqual(['gcp4', 'aws1', 'minih']);
    expect(r.skipped).toEqual([{ host: 'mbp', why: 'free cores -18.0 < 4' }, { host: 'gcp1', why: 'hq' }]);
    expect(formatRanking(r)).toBe('LAND_CHECK_HOSTS ordered=gcp4,aws1,minih skipped=mbp:free_cores_-18.0_<_4,gcp1:hq');
  });

  test('load per core above the line is busy even with free cores · unhealthy skipped', () => {
    const r = rankHostsByCapacity([
      { host: 'big', ncpu: 64, load1: 60, loadAt: fresh, health: 'healthy' },
      { host: 'sick', ncpu: 32, load1: 0, loadAt: fresh, health: 'unhealthy' },
      { host: 'ok', ncpu: 8, load1: 2, loadAt: fresh, health: 'healthy' },
    ], POL, NOW);
    expect(r.ordered).toEqual(['ok']);
    expect(r.skipped).toEqual([{ host: 'big', why: 'load/cpu 0.94 > 0.85' }, { host: 'sick', why: 'unhealthy' }]);
  });

  test('equal free cores → lower load per core first, then name', () => {
    const r = rankHostsByCapacity([
      { host: 'b', ncpu: 16, load1: 4, loadAt: fresh },
      { host: 'a', ncpu: 24, load1: 12, loadAt: fresh },
      { host: 'c', ncpu: 16, load1: 4, loadAt: fresh },
    ], POL, NOW);
    expect(r.ordered).toEqual(['b', 'c', 'a']);
  });

  test('all busy → ledger order (never an empty list) · only HQ → empty', () => {
    const r = rankHostsByCapacity([
      { host: 'mbp', ncpu: 12, load1: 30, loadAt: fresh },
      { host: 'gcp3', ncpu: 16, load1: 20, loadAt: fresh },
    ], POL, NOW);
    expect(r.ordered).toEqual(['mbp', 'gcp3']);
    expect(r.skipped.at(-1)).toEqual({ host: '*', why: 'all-busy: ledger order' });
    expect(rankHostsByCapacity([{ host: 'gcp1', hq: true }], POL, NOW).ordered).toEqual([]);
  });
});

describe('capacityOrder (the land command LAND_TSC_HOSTS)', () => {
  const facts = [
    { host: 'mbp', ncpu: 12, load1: 30, loadAt: fresh, health: 'healthy' },
    { host: 'gcp3', ncpu: 16, load1: 3, loadAt: fresh, health: 'healthy' },
    { host: 'gcp4', ncpu: 32, load1: 2, loadAt: fresh, health: 'healthy' },
  ];
  test('the lane host stays first when it has room', () => {
    expect(capacityOrder(['gcp3', 'mbp', 'gcp4'], 'gcp3', facts, POL, NOW)).toEqual(['gcp3', 'gcp4', 'mbp']);
  });
  test('a busy lane host loses first place · no lane = pure capacity', () => {
    expect(capacityOrder(['mbp', 'gcp3', 'gcp4'], 'mbp', facts, POL, NOW)).toEqual(['gcp4', 'gcp3', 'mbp']);
    expect(capacityOrder(['mbp', 'gcp3', 'gcp4'], undefined, facts, POL, NOW)).toEqual(['gcp4', 'gcp3', 'mbp']);
  });
  test('a host the facts do not know is unmeasured → after the measured ones', () => {
    expect(capacityOrder(['newbox', 'gcp3'], undefined, facts, POL, NOW)).toEqual(['gcp3', 'newbox']);
  });
});

describe('policy', () => {
  test('the repo file loads · a missing key throws naming it', () => {
    // 출처: #42361 — graphs/policies/land-checks-remote.yaml capacity (literal copy, independent of the loader)
    expect(loadCapacityPolicy()).toEqual({ minFreeCores: 4, maxLoadPerCpu: 0.85, maxFactAgeMin: 20, remeasureAfterMin: 3, cpuSpanMinSec: 20, minMemAvailGb: 12, localBonusCores: 8 });
    expect(() => parseCapacityPolicy('schema: 1\ncapacity:\n  min_free_cores: 4\n  max_load_per_cpu: 0.85\n')).toThrow('capacity.max_fact_age_min');
    expect(() => parseCapacityPolicy('schema: 1\n')).toThrow('capacity must be a mapping');
  });
});

test('re-gates a stopped receipt host even when its original pregate desk job is already done', () => {
  const kinds = parseJobKinds(`version: 1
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
  lost_grace_min: 2
  keep_done_min: 1440
  submit_per_tick_max: 40
  overrun_multiplier: 2
`);
  const store = fileDeskStore(mkdtempSync(join(tmpdir(), 'land-host-gone-')));
  const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const now = Date.parse('2026-12-06T00:00:00Z');
  const original = submit(store, kinds, { kind: 'pregate-light', by: 'judge', params: { pr: '39922', head } }, now).job;
  store.write({ ...original, status: 'done', host: 'gcp3', result: { rc: 0 }, endedAt: '2026-12-06T00:00:00.000Z' });
  const facts = [{ host: 'gcp3', health: 'unhealthy' as const, note: 'stopped' }, { host: 'gcp1', health: 'healthy' as const, note: null }];
  const desk = rehomeDesk(store, kinds, 1, () => strandedReceipts({ receipts: [{ host: 'gcp3', localRaw: false }], pregateHosts: ['gcp1'], unavailable: h => hostUnavailable(h, facts) }), () => now);
  expect(rehomeOne(desk, 39922, head, 0).action).toBe('requested');
});

test('gate desk can requeue an already successful job with a distinct regate token', () => {
  const kinds = parseJobKinds(`version: 1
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
  lost_grace_min: 2
  keep_done_min: 1440
  submit_per_tick_max: 40
  overrun_multiplier: 2
`);
  const store = fileDeskStore(mkdtempSync(join(tmpdir(), 'land-host-gone-token-')));
  const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const now = Date.parse('2026-12-06T00:00:00Z');
  const original = submit(store, kinds, { kind: 'pregate-light', by: 'judge', params: { pr: '39922', head } }, now).job;
  store.write({ ...original, status: 'done', host: 'gcp3', result: { rc: 0 }, endedAt: '2026-12-06T00:00:00.000Z' });
  const requeued = submit(store, kinds, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: '39922', head, regate: 'host-gone' } }, now);
  expect([requeued.requeued, requeued.job.status, requeued.job.params.regate]).toEqual([true, 'queued', 'host-gone']);
});

test('gate desk rejects duplicate policy keys instead of accepting an ambiguous kind pack', () => {
  expect(() => parseJobKinds(`version: 1
kinds: {}
desk:
  lost_grace_min: 2
  keep_done_min: 1440
  submit_per_tick_max: 40
  overrun_multiplier: 2
  overrun_multiplier: 2
`)).toThrow('Map keys must be unique');
});
