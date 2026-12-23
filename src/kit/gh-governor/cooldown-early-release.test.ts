// GH-COOLDOWN-EARLY-RELEASE — 12-23 05:00:28Z: a REST refusal held every caller 4 minutes while `rate_limit` already showed REST 4,993
// and GraphQL 4,678 left. A hold ends early, per counter, once that counter refilled after the hold began. Expected values are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkGhLimits, classifyGhCall, ghGovernorPolicyPath, noteRateLimit, parseGhGovernorPolicy, type GovernorDeps } from './index.js';
import type { RateBucket, RateWindow } from './rate-window.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
const HIT = Date.parse('2026-12-23T05:00:28.000Z');
const REST_LIMIT = 'gh: API rate limit exceeded for user ID 19355785. (HTTP 403)';
const sec = (ms: number): number => Math.floor(ms / 1000);
/** A counter whose hour started `startMs`. */
// 출처: #52349 — GitHub REST 시간당 한도(5,000)와 1시간 창을 그대로 옮긴 시험 고정값
const bucket = (remaining: number, startMs: number): RateBucket => ({ limit: 5000, remaining, reset: sec(startMs + 3_600_000) });

function setup(window: RateWindow | null, reason = REST_LIMIT): { d: GovernorDeps; reads: () => number } {
  const root = mkdtempSync(join(tmpdir(), 'gh-gov-release-')); roots.push(root);
  let now = HIT, reads = 0;
  const d: GovernorDeps = { stateRoot: root, now: () => now, seat: 'TC', policy, freshRateWindow: () => { reads++; return window; } };
  noteRateLimit(d, { secondary: /secondary/.test(reason), text: reason }, 'api rest', 'rest');
  now = HIT + 30_000;
  return { d, reads: () => reads };
}
const rest = classifyGhCall(['api', 'repos/o/r/compare/a...b']);
const graphql = classifyGhCall(['pr', 'view', '1', '--json', 'number']);

describe('a cooldown ends early for a counter that refilled after it began', () => {
  test('the shipped policy releases above 100 left', () => {
    expect(policy.cooldown.releaseRemainingMin).toBe(100);
  });

  test('the 05:00 incident: REST refilled → REST passes · GraphQL, whose hour began before the hold, still waits', () => {
    const { d } = setup({ at: HIT + 20_000, core: bucket(4993, HIT + 10_000), graphql: bucket(4678, HIT - 600_000) });
    expect(checkGhLimits(d, rest)).toEqual({ allow: true });
    const g = checkGhLimits(d, graphql);
    expect(g.allow).toBe(false);
    expect(!g.allow && g.message).toContain('[gh-governor] SKIPPED pr view · GitHub cooldown until 05:02:28Z');
  });

  test('a burst hold whose counter did not start a new hour stays', () => {
    const { d } = setup({ at: HIT + 20_000, core: bucket(1893, HIT - 1_200_000), graphql: null });
    expect(checkGhLimits(d, rest).allow).toBe(false);
  });

  test('a counter read before the hold began proves nothing', () => {
    const { d } = setup({ at: HIT - 1_000, core: bucket(4993, HIT + 10_000), graphql: null });
    expect(checkGhLimits(d, rest).allow).toBe(false);
  });

  test('100 or fewer left stays held', () => {
    const { d } = setup({ at: HIT + 20_000, core: bucket(100, HIT + 10_000), graphql: null });
    expect(checkGhLimits(d, rest).allow).toBe(false);
  });

  test('a secondary limit is never released by rate_limit (it does not show that limit) and does not read it', () => {
    const { d, reads } = setup({ at: HIT + 20_000, core: bucket(4993, HIT + 10_000), graphql: null }, 'HTTP 403: You have exceeded a secondary rate limit.');
    expect(checkGhLimits(d, rest).allow).toBe(false);
    expect(reads()).toBe(0);
  });

  test('no counter (read failed) keeps the hold', () => {
    const { d } = setup(null);
    expect(checkGhLimits(d, rest).allow).toBe(false);
  });
});
