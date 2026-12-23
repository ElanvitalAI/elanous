import { describe, expect, test } from 'bun:test';
import { estimateCapsuleRssMb, loadCapsuleRssPolicy } from './capsule-rss.js';
import { loadGitReadCachePolicy } from '../kit/git-read-cache/index.js';

// 출처: #43946 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
const policy = { recent_count: 10, default_mb: 450, min_mb: 100, max_mb: 1000 };
const row = (day: number, rss_mb: number | null) => ({ at: `2026-11-${String(day).padStart(2, '0')}T00:00:00Z`, rss_mb });

describe('capsule RSS estimate', () => {
  test('loads shipped policy without changing the git read cache policy', () => {
    const shipped = loadCapsuleRssPolicy();
    expect(shipped).toEqual({ recent_count: 100, default_mb: 450, min_mb: 100, max_mb: 4096 });
    expect(estimateCapsuleRssMb([], shipped)).toBe(450);
    expect(loadGitReadCachePolicy()).toEqual({ waitMs: 20000, staleLockMs: 60000, pollMs: 50, ttlMs: { merge_log: 60000, pr_refs: 60000, author_tree: 60000, churn_top: 600000, commit_time_flight: 60000, receipts: 30000, cell_lanes: 60000, pure_git: 172800000, pr_head_files: 21600000 } });
  });
  test('uses the latest valid ten, and nearest-rank p90', () => {
    expect(estimateCapsuleRssMb([row(1, 999), row(2, 100), row(3, 200), row(4, 300), row(5, 400), row(6, 500), row(7, 600), row(8, 700), row(9, 800), row(10, 900), row(11, 950), row(12, null), row(13, -1), { at: 'bad', rss_mb: 999 }], policy)).toBe(900);
  });
  test('clamps measured values and uses all available values below N', () => {
    expect(estimateCapsuleRssMb([row(1, 20)], policy)).toBe(100);
    expect(estimateCapsuleRssMb([row(1, 1200)], policy)).toBe(1000);
    expect(estimateCapsuleRssMb([row(1, 300), row(2, 500)], policy)).toBe(500);
  });
  test('empty and entirely invalid input use the configured default', () => {
    expect(estimateCapsuleRssMb([], policy)).toBe(450);
    expect(estimateCapsuleRssMb([row(1, null), row(2, NaN), row(3, -1), { at: 'bad', rss_mb: 300 }], policy)).toBe(450);
  });
  test('ties preserve input order and measured zero is valid', () => {
    expect(estimateCapsuleRssMb([row(1, 200), row(1, 800)], { ...policy, recent_count: 1 })).toBe(200);
    expect(estimateCapsuleRssMb([row(1, 0)], policy)).toBe(100);
  });
});
