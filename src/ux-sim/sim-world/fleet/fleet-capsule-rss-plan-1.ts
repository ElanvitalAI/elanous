import { estimateCapsuleRssMb, loadCapsuleRssPolicy } from '../../../resource-ledger/capsule-rss.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-CAPSULE-RSS-PLAN-1',
  title: 'Capsule RSS estimation uses recent ledger measurements and policy bounds',
  async run(ctx) {
    const shipped = loadCapsuleRssPolicy();
    const policy = { ...shipped, recent_count: 3, max_mb: 800 };
    const measurements = [
      { at: '2026-11-01T00:00:00Z', rss_mb: 4000 },
      { at: '2026-11-02T00:00:00Z', rss_mb: 200 },
      { at: '2026-11-03T00:00:00Z', rss_mb: 500 },
      { at: '2026-11-04T00:00:00Z', rss_mb: 900 },
      { at: '2026-11-05T00:00:00Z', rss_mb: null },
    ];
    const estimate = estimateCapsuleRssMb(measurements, policy);
    const selected = estimateCapsuleRssMb(measurements, { ...shipped, recent_count: 3 });
    const empty = estimateCapsuleRssMb([], shipped);
    ctx.recorder.event('capsule.rss.estimate', { estimate, selected, empty });
    if (estimate !== 800 || selected !== 900 || empty !== 450)
      return { ok: false, reason: 'capsule RSS estimate differs from literal expectations', diff: JSON.stringify({ estimate, selected, empty }) };
    return { ok: true };
  },
}];
