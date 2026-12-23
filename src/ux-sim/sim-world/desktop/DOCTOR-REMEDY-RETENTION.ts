import type { SimWorldScenario } from '../types.js';
import { planReleaseRetention, planPartRetention, retentionConfig, runRetention, type StoredObject } from '../../../../scripts/release-loop/release-retention.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-REMEDY-RETENTION',
  title: 'Five-release retention ceiling, live references, orphan grace and fail-closed',
  async run(ctx) {
    const cfg = retentionConfig();
    const now = Date.parse('2026-12-19T00:00:00Z');
    const old = '2026-11-01T00:00:00Z';
    const versions = Array.from({ length: 8 }, (_, i) => `0.4.${i + 9}`);
    const objects: StoredObject[] = versions.map(v => ({ name: `releases/${v}/app.zip`, updated: old }));
    const plan = planReleaseRetention(objects, new Set(['0.4.9', '0.4.16']), cfg, now);
    const kept = plan.decisions.filter(d => d.action === 'keep').map(d => d.name);
    const deleted: string[] = [];
    const receipts: string[] = [];
    const result = await runRetention(plan, { remove: async n => { deleted.push(n); }, writeReceipt: async (_n, b) => { receipts.push(b); } }, true, new Date(now), cfg.receiptsPrefix);
    if (cfg.keepReleases !== 5 || kept.length !== 5 || !kept.includes('releases/0.4.9/app.zip') || deleted.length !== 3 || result.failed.length || receipts.length !== 1) return { ok: false, diff: `ceiling: ${JSON.stringify({ kept, deleted, result })}` };
    const grace = planReleaseRetention(objects.map(o => o.name.includes('0.4.10/') ? { ...o, updated: '2026-12-18T00:00:00Z' } : o), new Set(['0.4.9', '0.4.16']), cfg, now);
    if (grace.decisions.find(d => d.name.includes('0.4.10/'))?.action !== 'grace') return { ok: false, diff: 'fresh orphan did not receive grace' };
    const refused = planReleaseRetention(objects, new Set(), cfg, now);
    const partRefused = planPartRetention([], new Set(), cfg, now, 'feed/doctor-remedy/', 'manifest.json');
    if (!refused.refused || !partRefused.refused) return { ok: false, diff: 'missing live references must refuse deletion' };
    ctx.recorder.event('desktop.doctor-remedy.retention', { kept: kept.length, deleted: deleted.length, receipt: receipts.length, failClosed: true });
    return { ok: true };
  },
}];
