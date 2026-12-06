import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadOfficialReviewCapRange,
  loadReviewHostCapsPolicy,
  parseReviewHostCapsPolicy,
  planReviewHostCaps,
  reviewHostBound,
} from './index.js';
import { liveSetReviewHostCap } from './live.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('review-host-caps policy alignment (1-8)', () => {
  test('shares official review gate range 1..8 and clamps 18-core/128GiB host bound to 8', () => {
    const gate = loadOfficialReviewCapRange();
    expect(gate).toEqual({ min: 1, max: 8 }); // 출처: #42191 official review gate 1..8

    const policy = loadReviewHostCapsPolicy();
    expect(policy.minCap).toBeGreaterThanOrEqual(1); // 출처: #42191 official review gate floor
    expect(policy.maxCap).toBeLessThanOrEqual(8); // 출처: #42191 official review gate ceiling
    expect(policy.maxCap).toBe(8);
    expect(reviewHostBound({ ncpu: 18, ramGiB: 128 }, policy)).toBe(8);

    const clamped = parseReviewHostCapsPolicy({
      pool_caps_file: '/tmp/POOL-CAPS.json',
      sync_tool: '/tmp/caps-sync.py',
      sync_timeout_sec: 10,
      route_purpose: 'pregate',
      bounds: { min_cap: 1, max_cap: 16, cores_per_slot: 2, ram_gib_per_slot: 8 }, // 출처: #42191 legacy max_cap 16 fixture
      step: 1,
      hosts_per_tick_max: 2,
      idle_load_per_cpu_max: 0.5,
      busy_load_per_cpu_min: 1.0,
    }, gate);
    expect(clamped.maxCap).toBe(8);
    expect(reviewHostBound({ ncpu: 18, ramGiB: 128 }, clamped)).toBe(8);

    const plan = planReviewHostCaps({
      waitP50: 18,
      target: 2,
      hosts: [{ host: 'mbp', ncpu: 18, ramGiB: 128, load1: 1.8, cap: 8 }], // 출처: #42191 18c/128GiB mbp fixture
      policy,
    });
    expect(plan.raises).toEqual([]);
    expect(plan.rows[0]?.status).toBe('at-bound');
    expect(plan.stuck).toBe(true);
  });

  test('liveSetReviewHostCap blocks raises above 8 even with an unclamped policy, while preserving 7->8 and revert on sync failure', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rhc-live-'));
    dirs.push(dir);
    const poolFile = join(dir, 'POOL-CAPS.json');
    writeFileSync(poolFile, JSON.stringify({ review_cap: { mbp: 8 } }));

    const policy = loadReviewHostCapsPolicy();
    const unclamped = { ...policy, maxCap: 16, poolCapsFile: poolFile }; // 출처: #42191 legacy unclamped policy fixture
    let syncCalls = 0;
    const blocked9 = liveSetReviewHostCap('mbp', 8, 9, unclamped, {
      sync: () => {
        syncCalls += 1;
        return { rc: 0, line: 'unexpected' };
      },
    });
    expect(blocked9.ok).toBe(false);
    expect(blocked9.line).toContain('outside official gate range 1..8');
    expect(syncCalls).toBe(0);
    expect(JSON.parse(readFileSync(poolFile, 'utf8')).review_cap).toEqual({ mbp: 8 });

    writeFileSync(poolFile, JSON.stringify({ review_cap: { mbp: 7 } }));
    const failedSync = liveSetReviewHostCap('mbp', 7, 8, { ...policy, poolCapsFile: poolFile }, {
      sync: () => ({ rc: 1, line: 'sync error' }),
    });
    expect(failedSync.ok).toBe(false);
    expect(JSON.parse(readFileSync(poolFile, 'utf8')).review_cap).toEqual({ mbp: 7 });

    const okSync = liveSetReviewHostCap('mbp', 7, 8, { ...policy, poolCapsFile: poolFile }, {
      sync: () => ({ rc: 0, line: 'mbp cap=8' }),
    });
    expect(okSync.ok).toBe(true);
    expect(JSON.parse(readFileSync(poolFile, 'utf8')).review_cap).toEqual({ mbp: 8 });
  });
});
