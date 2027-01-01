import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as retentionScenarios } from '../desktop/DOCTOR-REMEDY-RETENTION.js';
import { planPartRetention, retentionConfig } from '../../../../scripts/release-loop/release-retention.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-56883-PROOF',
  title: 'Doctor remedy retention preserves live and prior parts',
  async run(ctx) {
    // Exercise the existing desktop scene, including signed PC generations and release retention.
    const original = retentionScenarios.find(scene => scene.id === 'DOCTOR-REMEDY-RETENTION');
    if (!original) return { ok: false, diff: 'desktop retention scene missing' };
    const result = await original.run(ctx);
    if (!result.ok) return result;

    const prefix = 'feed/doctor-remedy/';
    const live = 'a'.repeat(64);
    const stale = 'b'.repeat(64);
    const objects = [
      { name: `${prefix}manifest.json`, updated: '2026-11-01T00:00:00Z' },
      { name: `${prefix}${live}-part.bin`, updated: '2026-11-01T00:00:00Z' },
      { name: `${prefix}${stale}-part.bin`, updated: '2026-11-01T00:00:00Z' },
      { name: `${prefix}notes.txt`, updated: '2026-11-01T00:00:00Z' },
    ];
    const plan = planPartRetention(objects, new Set([live]), retentionConfig(), Date.parse('2026-12-19T00:00:00Z'), prefix, 'manifest.json');
    const actions = plan.decisions.map(row => row.action);
    if (JSON.stringify(actions) !== JSON.stringify(['keep', 'keep', 'grace', 'keep'])) {
      return { ok: false, diff: `part retention actions: ${JSON.stringify(actions)}` };
    }
    const refused = planPartRetention(objects, new Set(), retentionConfig(), Date.parse('2026-12-19T00:00:00Z'), prefix, 'manifest.json');
    if (!refused.refused || refused.decisions.length !== 0) return { ok: false, diff: 'missing manifest references must refuse all decisions' };
    ctx.recorder.event('supervisors.doctor-remedy-retention-proof', { actions, refused: true });
    return { ok: true };
  },
}];
