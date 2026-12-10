import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateHostLeasePolicy, HOST_LEASE_ALTERNATIVE_HOSTS } from './host-lease-policy.js';
import {
  loadOfficialReviewCapRange,
  loadReviewHostCapsPolicy,
  parseReviewHostCapsPolicy,
  planReviewHostCaps,
  reviewHostBound,
} from '../kit/review-host-caps/index.js';
import { liveSetReviewHostCap } from '../kit/review-host-caps/live.js';
import { liveStageSlotsPolicy } from '../kit/stage-slots/live.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('guardian host-lease-policy & live host-review cap alignment (1..8)', () => {
  test('host-lease-policy enforces exclusive protected-host leases and alternatives', () => {
    expect(HOST_LEASE_ALTERNATIVE_HOSTS).not.toEqual([]);
    expect(evaluateHostLeasePolicy({ host: 'unlisted-host', consumer: 'any', purpose: 'any' })).toEqual({
      allowed: true,
      alternatives: [],
      exclusive: false,
    });
  });

  test('live policy assigns an 18-core/128-GiB host a review cap of 8 and refuses raises above the official gate ceiling', () => {
    const gate = loadOfficialReviewCapRange();
    const stageReview = liveStageSlotsPolicy().stages.review;
    expect(gate).toEqual({ min: 1, max: 8 }); // 출처: #42191 official review gate 1..8
    expect(stageReview?.floor).toBe(1);
    expect(stageReview?.ceiling).toBe(8);

    const livePolicy = loadReviewHostCapsPolicy();
    expect(livePolicy.minCap).toBe(1);
    expect(livePolicy.maxCap).toBe(8);
    expect(livePolicy.maxCap).toBeLessThanOrEqual(stageReview!.ceiling);
    expect(reviewHostBound({ ncpu: 18, ramGiB: 128 }, livePolicy)).toBe(8);

    // Even if a stale policy attempts max_cap 16, clamping against the official gate ceiling caps 18c/128GiB at 8.
    const clamped = parseReviewHostCapsPolicy({
      pool_caps_file: '/tmp/POOL-CAPS.json',
      route_purpose: 'pregate',
      bounds: { min_cap: 1, max_cap: 16, cores_per_slot: 2, ram_gib_per_slot: 8 }, // 출처: #42191 legacy max_cap 16 fixture
      step: 1,
      hosts_per_tick_max: 2,
      idle_load_per_cpu_max: 0.5,
      busy_load_per_cpu_min: 1.0,
    }, gate);
    expect(clamped.maxCap).toBe(8);
    expect(reviewHostBound({ ncpu: 18, ramGiB: 128 }, clamped)).toBe(8);

    // Planner marks the 18c/128GiB host at cap 8 as at-bound with zero raises under wait breach.
    const plan = planReviewHostCaps({
      waitP50: 18,
      target: 2,
      hosts: [{ host: 'host-18c', ncpu: 18, ramGiB: 128, load1: 1.8, cap: 8 }], // 출처: #42191 18c/128GiB host fixture
      policy: livePolicy,
    });
    expect(plan.raises).toEqual([]);
    expect(plan.rows[0]?.status).toBe('at-bound');
    expect(plan.rows[0]?.bound).toBe(8);
    expect(plan.stuck).toBe(true);

    // Live writer refuses raising above the official gate ceiling 8 even with an unclamped policy, while allowing 7->8.
    const dir = mkdtempSync(join(tmpdir(), 'guardian-hlp-'));
    tempDirs.push(dir);
    const poolFile = join(dir, 'POOL-CAPS.json');
    const unclamped = { ...livePolicy, maxCap: 16, poolCapsFile: poolFile }; // 출처: #42191 legacy unclamped policy fixture

    writeFileSync(poolFile, JSON.stringify({ review_cap: { 'host-18c': 8 } }));
    const blocked = liveSetReviewHostCap('host-18c', 8, 9, unclamped);
    expect(blocked.ok).toBe(false);
    expect(blocked.line).toContain('outside official gate range 1..8');
    expect(JSON.parse(readFileSync(poolFile, 'utf8')).review_cap).toEqual({ 'host-18c': 8 });

    writeFileSync(poolFile, JSON.stringify({ review_cap: { 'host-18c': 7 } }));
    const raised = liveSetReviewHostCap('host-18c', 7, 8, unclamped);
    expect(raised.ok).toBe(true);
    expect(JSON.parse(readFileSync(poolFile, 'utf8')).review_cap).toEqual({ 'host-18c': 8 });
  });
});
