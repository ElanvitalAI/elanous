// LAND-CHECKS-REMOTE-BY-CAPACITY — host ranking by the guardian's capacity facts. Literal expectations (OPS-RULES 11).
import { describe, expect, test } from 'bun:test';
import { capacityOrder, formatRanking, loadCapacityPolicy, parseCapacityPolicy, rankHostsByCapacity } from './land-check-hosts.js';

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
    expect(capacityOrder(['gcp3', 'mbp', 'gcp4'], 'gcp3', facts, POL, NOW)).toEqual(['gcp3', 'gcp4']);
  });
  test('a busy lane host loses first place · no lane = pure capacity', () => {
    expect(capacityOrder(['mbp', 'gcp3', 'gcp4'], 'mbp', facts, POL, NOW)).toEqual(['gcp4', 'gcp3']);
    expect(capacityOrder(['mbp', 'gcp3', 'gcp4'], undefined, facts, POL, NOW)).toEqual(['gcp4', 'gcp3']);
  });
  test('a host the facts do not know is unmeasured → after the measured ones', () => {
    expect(capacityOrder(['newbox', 'gcp3'], undefined, facts, POL, NOW)).toEqual(['gcp3', 'newbox']);
  });
});

describe('policy', () => {
  test('the repo file loads · a missing key throws naming it', () => {
    // 출처: #42361 — graphs/policies/land-checks-remote.yaml capacity (literal copy, independent of the loader)
    expect(loadCapacityPolicy()).toEqual({ minFreeCores: 4, maxLoadPerCpu: 0.85, maxFactAgeMin: 15, minMemAvailGb: 12 });
    expect(() => parseCapacityPolicy('schema: 1\ncapacity:\n  min_free_cores: 4\n  max_load_per_cpu: 0.85\n')).toThrow('capacity.max_fact_age_min');
    expect(() => parseCapacityPolicy('schema: 1\n')).toThrow('capacity must be a mapping');
  });
});
