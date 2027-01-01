import { isDeepStrictEqual } from 'node:util';
import { estimateCapsuleRssMb, loadCapsuleRssPolicy } from '../../../resource-ledger/capsule-rss.js';
import { loadGitReadCachePolicy } from '../../../kit/git-read-cache/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-054115400AE0DFA5AA56-PROOF',
  title: 'RSS observations preserve the shipped Git read cache policy',
  async run(ctx) {
    const events = [
      { at: '2026-11-01T00:00:00Z', rss_mb: 120 },
      { at: '2026-11-02T00:00:00Z', rss_mb: 900 },
      { at: '2026-11-03T00:00:00Z', rss_mb: null },
    ];
    const before = loadGitReadCachePolicy();
    const policy = loadCapsuleRssPolicy();
    const estimate = estimateCapsuleRssMb(events, policy);
    const empty = estimateCapsuleRssMb([], policy);
    const after = loadGitReadCachePolicy();
    ctx.recorder.event('capsule.rss.observations', { events, policy, estimate, empty, before, after });
    const expectedCache = { waitMs: 20000, staleLockMs: 60000, pollMs: 50, ttlMs: {
      merge_log: 60000, pr_refs: 60000, author_tree: 60000, churn_top: 600000,
      commit_time_flight: 60000, receipts: 30000, cell_lanes: 60000, pure_git: 172800000, pr_head_files: 21600000,
    } };
    const expectedPolicy = { recent_count: 100, default_mb: 450, min_mb: 100, max_mb: 4096 };
    if (!isDeepStrictEqual(policy, expectedPolicy) || estimate !== 900 || empty !== 450 ||
        !isDeepStrictEqual(before, expectedCache) || !isDeepStrictEqual(after, expectedCache)) {
      return simWorldFailure(JSON.stringify({ policy, estimate, empty, before, after }), 'RSS and cache policy literals');
    }
    return { ok: true };
  },
}];
